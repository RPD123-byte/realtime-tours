import * as Speech from "expo-speech";
import { setAudioModeAsync } from "expo-audio";
import { useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import { bearing, distanceM, type Fix, type LatLng } from "../../shared/geo";
import type { GuidePlace, TileGuide } from "../../shared/types";
import { getCompassHeading } from "./location";

// Everything here runs on the phone, no AI and no network:
//  - only notable places are narrated (the server's top tier, plus on-demand ones once written); shops and offices never are
//  - entering a block: short intro (full guide only), then its 3 most notable places
//  - walking within SNAP_M of a notable place queues it
//  - a story is never cut for a shop you pass; it is only cut when a new notable place is within SNAP_M *and* the
//    one playing is no longer within SNAP_M
//  - each story opens with where it is relative to you at that moment, bridged from a café or shop you can see:
//    "To your right is Café Norden. Around the corner, about 60 metres ahead to your left, is the Round Tower."
export const SNAP_M = 40;
const TOP_N = 3;
const AT_M = 10; // "You're right at …" (only with a precise fix)
const AT_ACC_M = 10;
const SNAP_ACC_M = 30; // fixes worse than this (indoors, upstairs) don't snap to anything nearby
const ANCHOR_M = 20; // a café/shop this close can open a story about a place farther away
const BRIDGE_FROM_M = 30; // only bridge when the notable place is at least this far
const STORY_MIN_CHARS = 120; // an unwritten place needs at least a Wikipedia-length text to be narrated
const DROP_FAR_M = 120; // never start a place farther than this
const BEHIND_SKIP_M = 60; // don't start a place that's behind you and farther than this
const KEEP_ON_NEW_BLOCK_M = 70; // entering a new block clears older queued places unless they're this close
const DROP_AWAY_M = 30; // drop if you're this much farther than when it was queued

type Item = {
  key: string;
  title: string;
  subtitle: string;
  body: string;
  place?: { lat: number; lng: number; name: string; height_m?: number };
  queuedDist?: number;
  startDist?: number;
  tileId?: string;
};
type NState = { now: Item | null; queue: Item[]; muted: boolean; paused: boolean; voiceName: string; voiceQuality: string };

let s: NState = { now: null, queue: [], muted: false, paused: false, voiceName: "default", voiceQuality: "Default" };
const subs = new Set<() => void>();
const set = (p: Partial<NState>) => { s = { ...s, ...p }; subs.forEach((f) => f()); };
export const useNarrator = () => useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, () => s);

const spoken = new Map<string, number>();
const recentlySpoken = (key: string) => Date.now() - (spoken.get(key) ?? 0) < NAME_REPEAT_MS;
let playbackGeneration = 0;
let speechWork: Promise<unknown> = Promise.resolve();
function stopSpeech() {
  ++playbackGeneration;
  speechWork = speechWork.then(() => Speech.stop()).catch(() => {});
}
const spokenNames = new Map<string, number>(); // same-named places in neighbouring blocks (e.g. "Nørreport") are said once
const NAME_REPEAT_MS = 10 * 60 * 1000;
const introducedBlocks = new Set<string>();
let voice: string | undefined;
let lastFix: Fix | null = null;
let lastGuide: TileGuide | undefined;

// ---------------------------------------------------------------- voice: best free on-device voice

export async function initNarrator() {
  await setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: "duckOthers" }).catch(() => {});
  try {
    const voices = await Speech.getAvailableVoicesAsync();
    const en = voices.filter((v) => v.language?.toLowerCase().startsWith("en"));
    // iOS: Premium > Enhanced > compact. Android: network/"Enhanced" Google voices rank first.
    const rank = (q: string) => (q === "Premium" ? 0 : q === "Enhanced" ? 1 : 2);
    const region = (l: string) => (/en[-_]gb/i.test(l) ? 0 : /en[-_](us|au|ie)/i.test(l) ? 1 : 2);
    en.sort((a, b) => rank(String(a.quality)) - rank(String(b.quality)) || region(a.language) - region(b.language));
    const best = en[0];
    if (best) {
      voice = best.identifier;
      set({ voiceName: `${best.name} (${best.language})`, voiceQuality: String(best.quality ?? "Default") });
    }
  } catch { /* system default */ }
}

// ---------------------------------------------------------------- direction phrase

// Which way you're facing. Looking at the screen: the way the phone points (compass). Phone in a pocket: the way you're
// walking (GPS course). Neither: the last direction seen in the past 30 s, so a brief gap doesn't fall back to compass points.
let lastHeading: { h: number; t: number } | null = null;
const HEADING_MEMORY_MS = 30_000;
function headingNow(): number | null {
  const f = lastFix;
  const course = f?.heading != null && f.heading >= 0 && (f.speed ?? 0) >= 0.5 ? f.heading : null;
  const compass = getCompassHeading();
  const looking = AppState?.currentState === "active";
  const h = compass != null && (looking || course == null) ? compass : course ?? compass;
  if (h != null) { lastHeading = { h, t: Date.now() }; return h; }
  return lastHeading && Date.now() - lastHeading.t < HEADING_MEMORY_MS ? lastHeading.h : null;
}

const COMPASS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];

const compassPoint = (you: LatLng, place: LatLng) => COMPASS[Math.round(bearing(you, place) / 45) % 8];
/** "ahead to your right, to the northeast" (or just "to the northeast" when we don't know which way you face) */
function whereIs(you: LatLng, place: LatLng): string {
  const rel = relativeDirection(you, place);
  return rel.startsWith("to the ") ? rel : `${rel}, to the ${compassPoint(you, place)}`;
}

/** "to your right", "ahead of you", "to the north" … */
export function relativeDirection(you: LatLng, place: LatLng): string {
  const b = bearing(you, place);
  const h = headingNow();
  if (h == null) return `to the ${COMPASS[Math.round(b / 45) % 8]}`;
  const rel = (b - h + 360) % 360;
  if (rel < 30 || rel >= 330) return "ahead of you";
  if (rel < 75) return "ahead to your right";
  if (rel < 130) return "to your right";
  if (rel < 230) return "behind you";
  if (rel < 285) return "to your left";
  return "ahead to your left";
}
const cap = (t: string) => t[0].toUpperCase() + t.slice(1);
const said = (name: string) => name.replace(/[.\s]+$/, ""); // "Nørreport St." would end the sentence twice
const roundM = (d: number) => (d < 100 ? Math.round(d / 10) * 10 : Math.round(d / 50) * 50);

export function directionPhrase(you: Fix | LatLng, place: { lat: number; lng: number; name: string }): string {
  const d = distanceM(you, place);
  const acc = (you as Fix).acc;
  if (d <= AT_M && acc != null && acc <= AT_ACC_M) return `You're right at ${said(place.name)}.`;
  if (d < BRIDGE_FROM_M) return `${cap(relativeDirection(you, place))} is ${said(place.name)}.`;
  return `About ${roundM(d)} metres ${whereIs(you, place)}, is ${said(place.name)}.`.replace(/^(About \d+ metres to the \w+),/, "$1");
}

/** Visible café/shop/bar next to you that isn't worth a story itself: the hook that leads to the notable place. */
function anchorFor(you: Fix, target: { lat: number; lng: number; name: string }) {
  if (!lastGuide || you.acc == null || you.acc > 15) return undefined;
  return lastGuide.places
    .filter((p) => (p.icon === "food" || p.icon === "coffee" || p.icon === "bar" || p.icon === "shop") && !narratable(p) && p.name !== target.name)
    .map((p) => ({ p, d: distanceM(you, p) }))
    .filter((x) => x.d <= ANCHOR_M)
    .sort((a, b) => a.d - b.d)[0]?.p;
}

/** Opening line for a story: "To your right is Café Norden. Around the corner, about 60 metres ahead to your left, is the Round Tower." */
export function openingFor(you: Fix, place: { lat: number; lng: number; name: string }): string {
  const d = distanceM(you, place);
  const anchor = d >= BRIDGE_FROM_M ? anchorFor(you, place) : undefined;
  if (!anchor) return directionPhrase(you, place);
  const lead = d <= 120 && !relativeDirection(you, place).startsWith("ahead of") ? "Just around the corner" : "On this block";
  return `${cap(relativeDirection(you, anchor))} is ${said(anchor.name)}. ${lead}, about ${roundM(d)} metres ${whereIs(you, place)}, is ${said(place.name)}.`;
}

/** Tall things nearby are easiest to find by looking up. */
function lookUp(you: LatLng, place: { lat: number; lng: number; height_m?: number }): string {
  const h = place.height_m;
  if (!h || h < 15 || distanceM(you, place) > 150) return "";
  return ` Look up: it rises about ${h < 100 ? Math.round(h) : Math.round(h / 10) * 10} metres.`;
}

// ---------------------------------------------------------------- queue

function play(item: Item) {
  let text = item.body;
  if (item.place && lastFix) {
    item.startDist = distanceM(lastFix, item.place);
    text = `${openingFor(lastFix, item.place)}${lookUp(lastFix, item.place)} ${item.body}`;
  }
  spoken.set(item.key, Date.now());
  if (item.place) spokenNames.set(item.place.name.toLowerCase(), Date.now());
  set({ now: item, paused: false });
  if (__DEV__) console.log(`[narrate] ${item.queuedDist != null ? Math.round(item.queuedDist) + "m→" + Math.round(item.startDist ?? 0) + "m " : ""}${text.slice(0, 110)}`);
  const generation = ++playbackGeneration;
  speechWork = speechWork.then(() => {
    if (generation !== playbackGeneration || s.paused || s.muted) return;
    const finished = () => { if (generation === playbackGeneration) next(); };
    Speech.speak(text, { voice, rate: s.voiceQuality === "Default" ? 0.96 : 1.0,
      useApplicationAudioSession: true, onDone: finished, onError: finished });
  }).catch(() => { if (generation === playbackGeneration) next(); });
}

function tooFar(item: Item): boolean {
  if (!item.place || !lastFix) return false;
  const d = distanceM(lastFix, item.place);
  if (d > DROP_FAR_M || (item.queuedDist != null && d > item.queuedDist + DROP_AWAY_M)) return true;
  const h = headingNow();
  if (h != null && d > BEHIND_SKIP_M) {
    const rel = (bearing(lastFix, item.place) - h + 360) % 360;
    if (rel >= 130 && rel < 230) return true; // behind you and not close: you've passed it
  }
  return false;
}

function next() {
  if (s.paused) return;
  let queue = s.queue;
  let head: Item | undefined;
  while ((head = queue[0]) && tooFar(head)) { // skip what you've walked away from
    if (__DEV__) console.log(`[narrate] skipped ${head.title} (walked away)`);
    queue = queue.slice(1);
  }
  if (!head || s.muted) return set({ now: null, queue: s.muted ? [] : queue.slice(1) });
  set({ queue: queue.slice(1) });
  play(head);
}

function enqueue(item: Item, where: "front" | "back" = "back") {
  if (s.muted || recentlySpoken(item.key) || s.now?.key === item.key) return;
  if (item.place) {
    const name = item.place.name.toLowerCase();
    const t = spokenNames.get(name);
    if ((t && Date.now() - t < NAME_REPEAT_MS) || s.now?.place?.name.toLowerCase() === name) return;
  }
  if (item.place && lastFix) item.queuedDist = distanceM(lastFix, item.place);
  if (tooFar(item)) return;
  const existing = s.queue.findIndex((queued) => queued.key === item.key ||
    (item.place && queued.place?.name.toLowerCase() === item.place.name.toLowerCase()));
  if (existing >= 0) {
    const queue = [...s.queue];
    const old = queue.splice(existing, 1)[0];
    const updated = { ...item, queuedDist: old.queuedDist };
    queue.splice(where === "front" ? 0 : existing, 0, updated);
    set({ queue });
    return;
  }
  if (!s.now) return play(item);
  set({ queue: where === "front" ? [item, ...s.queue] : [...s.queue, item] });
}

const placeItem = (p: GuidePlace): Item => ({
  key: `place:${p.id}`, title: p.name, subtitle: p.category, body: p.narration, place: { lat: p.lat, lng: p.lng, name: p.name, height_m: p.height_m },
});

/** Worth a story: the server's notable tier, or an on-demand place once written (or with a Wikipedia-length text). */
export function narratable(p: GuidePlace): boolean {
  if (!p.narration) return false;
  const tier = p.tier ?? (p.importance >= 3 ? "notable" : "minor");
  if (tier === "minor") return false;
  return !p.unresearched || p.narration.length >= STORY_MIN_CHARS;
}

/** Call on every fix and whenever the current block's guide changes. */
export function narrateFor(fix: Fix | null, guide: TileGuide | undefined) {
  if (!fix) return;
  lastFix = fix;
  if (guide) lastGuide = guide;

  // 1) prune queued places you've walked away from (the one playing is never cut for that alone)
  const kept = s.queue.filter((i) => !tooFar(i));
  if (kept.length !== s.queue.length) set({ queue: kept });
  if (!guide) return;

  // 2) entering a block: intro (full guide only, and only before any of its places), then its most notable places
  if (!introducedBlocks.has(guide.tile_id)) {
    introducedBlocks.add(guide.tile_id);
    // new block: forget queued places from the old one unless they're still right here
    const stay = s.queue.filter((i) => i.place ? distanceM(fix, i.place) <= KEEP_ON_NEW_BLOCK_M : i.tileId === guide.tile_id);
    if (stay.length !== s.queue.length) {
      if (__DEV__) console.log(`[narrate] dropped ${s.queue.length - stay.length} queued from previous block`);
      set({ queue: stay });
    }
    if (!guide.draft && guide.tile_narration) {
      enqueue({ key: `tile:${guide.tile_id}`, tileId: guide.tile_id, title: guide.places[0]?.name ?? "This block", subtitle: "About this block", body: guide.tile_narration });
    }
    const top = guide.places
      .filter((p) => narratable(p) && distanceM(fix, p) <= DROP_FAR_M)
      .sort((a, b) => (b.notability ?? b.importance * 15) - (a.notability ?? a.importance * 15) || distanceM(fix, a) - distanceM(fix, b))
      .slice(0, TOP_N);
    for (const p of top) enqueue(placeItem(p));
  } else if (!guide.draft && !recentlySpoken(`tile:${guide.tile_id}`) && guide.tile_narration && !guide.places.some((p) => recentlySpoken(`place:${p.id}`))) {
    // full guide arrived after the quick one, before anything was said about this block
    enqueue({ key: `tile:${guide.tile_id}`, tileId: guide.tile_id, title: guide.places[0]?.name ?? "This block", subtitle: "About this block", body: guide.tile_narration }, "front");
  }

  // 3) snapping: a notable place within SNAP_M goes to the front. A poor fix (indoors, upstairs) snaps to nothing.
  if (fix.acc != null && fix.acc > SNAP_ACC_M) return;
  const near = guide.places
    .filter(narratable)
    .map((p) => ({ p, d: distanceM(fix, p) }))
    .filter((x) => x.d <= SNAP_M)
    .sort((a, b) => b.d - a.d); // farthest first so the nearest ends up at the very front
  for (const { p } of near) enqueue(placeItem(p), "front");

  // 4) switch only when the place playing is out of snapping range and a new notable place is in it
  const now = s.now;
  const head = s.queue[0];
  if (now?.place && head?.place && distanceM(fix, now.place) > SNAP_M && distanceM(fix, head.place) <= SNAP_M) {
    if (__DEV__) console.log(`[narrate] switch ${now.title} → ${head.title}`);
    stopSpeech();
    set({ now: null, paused: false });
    next();
  }
}

// ---------------------------------------------------------------- controls

/** Play a place now (play button in the sheet). */
export function playPlace(p: GuidePlace) {
  spoken.set(`place:${p.id}`, Date.now());
  spokenNames.set(p.name.toLowerCase(), Date.now());
  stopSpeech();
  set({ muted: false, queue: s.queue.filter((i) => i.key !== `place:${p.id}`) });
  play(placeItem(p));
}

export async function togglePause() {
  if (!s.now) return;
  if (Platform.OS === "android") {
    // Android's TTS engine has no pause/resume API: resume restarts the current story.
    if (s.paused) play(s.now);
    else { stopSpeech(); set({ paused: true }); }
  } else if (s.paused) { await Speech.resume(); set({ paused: false }); }
  else { await Speech.pause(); set({ paused: true }); }
}

export function skip() {
  stopSpeech();
  set({ now: null, paused: false });
  next();
}

export function toggleMute() {
  const muted = !s.muted;
  if (muted) { stopSpeech(); set({ muted, now: null, queue: [], paused: false }); }
  else set({ muted });
}

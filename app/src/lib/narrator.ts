import { recordDiagnostic } from "./diagnostics";
import * as Speech from "expo-speech";
import { setAudioModeAsync } from "expo-audio";
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { bearing, distanceM, type Fix, type LatLng } from "../../shared/geo";
import type { GuidePlace, Handoff, RouteStep, TileGuide } from "../../shared/types";
import { HANDOFF_PREFIX } from "../../shared/types";
import { findMentions, HANDOFF_PHRASES, inlineDirection, lastSentenceEnd, lastWordsStart, type Mention, routeSentence, splitAt, withDirection, withHandoffPhrase } from "./inline";
import type { LevelState } from "./level";
import { stripMarkers } from "../../shared/icons";
import { getCompassHeading } from "./location";
import { loadVoice, onVoiceStatus, pauseKokoro, resumeKokoro, speakKokoro, stopKokoro, voiceStatus, VOICE_LABEL, waitForVoice } from "./voice";

// Everything here runs on the phone, no AI and no network:
//  - each block has one narrative, told in parts (TileGuide.story), written before you arrive: entering the block queues all of it
//  - where things are is said inside the narrative: after the first mention of a place on the block in a part, the phone
//    adds where it is from you ("…at Torvehallerne, to your right, the stalls…"). The part is spoken in pieces split at
//    those names, and each direction is worked out about 10 words before its name is reached, so it fits where you are then
//  - a narrative may end "There will be more action at X." (a notable place up to 3 blocks away), said in one of
//    HANDOFF_PHRASES (random, never the same twice in a row): the phone asks the
//    server for Apple Maps walking directions when that part starts and adds "To get to X, turn to your right and…"
//  - up in a building (or below the street) none of this is added: the narrative plays as written
//  - the narrative plays in the order it was written: walking near a place doesn't reorder or cut it
//  - if you're on the block while it's still being written, it streams in part by part and each part plays as it arrives
//  - no story 25 s after entering a block (server trouble): a short intro and the 3 most notable places instead
//  - shops and offices are never narrated
//  - walking within SNAP_M of a place moves its part of the story to the front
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
const NARRATE_MIN_SCORE = 15; // the top 20 of a sparse block is padded with ordinary shops; those get no story
const ANCHOR_REPEAT_MS = 10 * 60 * 1000; // a café opens at most one story every 10 minutes
const usedAnchors = new Map<string, number>();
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
  story?: boolean; // part of a block story: stays queued while you're on the block, and isn't merged with other parts
  route?: Promise<RouteStep[] | null>; // walking route to the narrative's handoff place, asked for when the part starts
  routeSteps?: RouteStep[] | null;
  handoffPhrase?: number; // which of HANDOFF_PHRASES ends this part
};
/** `line` is the piece being spoken and how far into it the voice is (character index), for the on-screen transcript. */
type NState = {
  now: Item | null; queue: Item[]; paused: boolean; voiceName: string; voiceQuality: string;
  /** `rest`: the part's remaining text, not yet built into `text` (shown greyed so the whole part can be read) */
  line: { text: string; at: number; rest?: string } | null; rate: number;
  plays: number; // goes up each time a story starts or is replayed
  /** the last story told; it stays in the player after it ends so you can replay it */
  last: Item | null;
};

const VOICE_WAIT_MS = 15_000;
/** A block story's parts as written (markers removed), for the player to show the whole story. */
export function storyParts(tileId?: string): string[] {
  const g = tileId ? guides.get(tileId) : undefined;
  return (g?.story ?? []).map((p) => stripMarkers(p.text));
}

let s: NState = { now: null, queue: [], paused: false, voiceName: "default", voiceQuality: "Default", line: null, rate: 1, last: null, plays: 0 };
const subs = new Set<() => void>();
const set = (p: Partial<NState>) => { s = { ...s, ...p }; subs.forEach((f) => f()); };
export const useNarrator = () => useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, () => s);

const spoken = new Map<string, number>();
const recentlySpoken = (key: string) => Date.now() - (spoken.get(key) ?? 0) < NAME_REPEAT_MS;
let playbackGeneration = 0;
let speechWork: Promise<unknown> = Promise.resolve();
function stopSpeech() {
  recordDiagnostic("playback.stop", { key: s.now?.key, line: s.line, fix: lastFix });
  ++playbackGeneration;
  stopKokoro();
  speechWork = speechWork.then(() => Speech.stop()).catch(() => {});
}
const spokenNames = new Map<string, number>(); // same-named places in neighbouring blocks (e.g. "Nørreport") are said once
const NAME_REPEAT_MS = 10 * 60 * 1000;
const introducedBlocks = new Set<string>();
let voice: string | undefined;
let lastFix: Fix | null = null;
let lastGuide: TileGuide | undefined;
const guides = new Map<string, TileGuide>(); // latest guide per block, for the place names a part may mention
type RouteRequester = (from: LatLng, to: LatLng) => Promise<RouteStep[] | null>;
let routeRequester: RouteRequester | null = null;
export function setRouteRequester(fn: RouteRequester | null) { routeRequester = fn; }
// Up in a building (or below street level): no left/right or compass directions, and nothing snaps.
let level: LevelState = { level: "street", rise: 0 };

// ---------------------------------------------------------------- voice: Kokoro on the phone; the system voice until it's downloaded

// Silent mode: the simulator runs the narrator without sound (no audio in your headphones while testing).
let silent = false;
const SILENT_SPEEDUP = 4;
function onSimulator(): boolean {
  try { return require("expo-device").isDevice === false; } catch { return false; } // older builds lack expo-device
}
/** A story is on screen in the player (playing, paused or just finished). */
export const storyShown = () => !!(s.now ?? s.last);

export async function initNarrator() {
  if (__DEV__ && onSimulator()) { silent = true; console.log("[narrate] simulator: silent mode (no audio)"); }
  onVoiceStatus((v) => { if (v.state === "ready") set({ voiceName: VOICE_LABEL, voiceQuality: "Kokoro" }); });
  void loadVoice(silent);
  await setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: "duckOthers" }).catch(() => {});
  try {
    const voices = await Speech.getAvailableVoicesAsync();
    const en = voices.filter((v) => v.language?.toLowerCase().startsWith("en"));
    // Premium > Enhanced > compact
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
  if (level.level !== "street") return ""; // indoors: the story starts without directions
  const acc = (you as Fix).acc;
  if (d <= AT_M && acc != null && acc <= AT_ACC_M) return `You're right at ${said(place.name)}.`;
  if (d < BRIDGE_FROM_M) return `${cap(relativeDirection(you, place))} is ${said(place.name)}.`;
  return `About ${roundM(d)} metres ${whereIs(you, place)}, is ${said(place.name)}.`.replace(/^(About \d+ metres to the \w+),/, "$1");
}

/** Visible café/shop/bar next to you that isn't worth a story itself: the hook that leads to the notable place. */
function anchorFor(you: Fix, target: { lat: number; lng: number; name: string }) {
  if (!lastGuide || you.acc == null || you.acc > 15) return undefined;
  return lastGuide.places
    .filter((p) => (p.icon === "food" || p.icon === "coffee" || p.icon === "bar" || p.icon === "shop") && !narratable(p) && p.name !== target.name
      && Date.now() - (usedAnchors.get(p.name) ?? 0) > ANCHOR_REPEAT_MS)
    .map((p) => ({ p, d: distanceM(you, p) }))
    .filter((x) => x.d <= ANCHOR_M)
    .sort((a, b) => a.d - b.d)[0]?.p;
}

/** Opening line for a story: "To your right is Café Norden. Around the corner, about 60 metres ahead to your left, is the Round Tower." */
export function openingFor(you: Fix, place: { lat: number; lng: number; name: string }): string {
  if (level.level !== "street") return directionPhrase(you, place);
  const d = distanceM(you, place);
  const anchor = d >= BRIDGE_FROM_M ? anchorFor(you, place) : undefined;
  if (!anchor) return directionPhrase(you, place);
  usedAnchors.set(anchor.name, Date.now());
  const lead = d <= 120 && !relativeDirection(you, place).startsWith("ahead of") ? "Just around the corner" : "On this block";
  return `${cap(relativeDirection(you, anchor))} is ${said(anchor.name)}. ${lead}, about ${roundM(d)} metres ${whereIs(you, place)}, is ${said(place.name)}.`;
}

/** Tall things nearby are easiest to find by looking up. */
function lookUp(you: LatLng, place: { lat: number; lng: number; height_m?: number }): string {
  const h = place.height_m;
  if (level.level !== "street") return "";
  if (!h || h < 15 || distanceM(you, place) > 150) return "";
  return ` Look up: it rises about ${h < 100 ? Math.round(h) : Math.round(h / 10) * 10} metres.`;
}

// ---------------------------------------------------------------- queue

function blockSpots(tileId?: string) {
  const g = (tileId && guides.get(tileId)) || lastGuide;
  return (g?.places ?? []).map((p) => ({ name: p.name, lat: p.lat, lng: p.lng }));
}

/** The handoff this part ends with, once the block's final guide has named it. */
function handoffFor(item: Item): Handoff | undefined {
  const h = item.tileId ? guides.get(item.tileId)?.handoff : undefined;
  return h && item.body.includes(HANDOFF_PREFIX + h.name) ? h : undefined;
}
function askRoute(item: Item) {
  const h = handoffFor(item);
  if (!h || item.route || !routeRequester || !lastFix) return;
  item.route = routeRequester(lastFix, h).catch(() => null);
  void item.route.then((steps) => { item.routeSteps = steps; });
}

/** A handoff phrase for this part: random, never the one used last time; the same one if the part is played again. */
let lastHandoff = -1;
function handoffPhrase(item: Item): number {
  if (item.handoffPhrase == null) {
    let i: number;
    do i = Math.floor(Math.random() * HANDOFF_PHRASES.length); while (i === lastHandoff);
    item.handoffPhrase = lastHandoff = i;
  }
  return item.handoffPhrase;
}

function play(item: Item) {
  const written = stripMarkers(item.body); // icon markers are for reading, not speaking
  const handoffPiece = !!item.story && written.includes(HANDOFF_PREFIX);
  // "There will be more action at X." is how the story marks its handoff; it's said in one of many ways
  const body = handoffPiece ? withHandoffPhrase(written, HANDOFF_PREFIX, handoffPhrase(item)) : written;
  const street = level.level === "street" && !!lastFix;
  // a story part is spoken in pieces, split right after each place it names; the quick fallback opens with where it is
  const mentions: Mention[] = item.story && street ? findMentions(body, blockSpots(item.tileId)) : [];
  const pieces = splitAt(body, mentions);
  if (!item.story && item.place && lastFix) {
    item.startDist = distanceM(lastFix, item.place);
    pieces[0] = `${openingFor(lastFix, item.place)}${lookUp(lastFix, item.place)} ${pieces[0]}`.trim();
  }
  if (handoffPiece) askRoute(item);
  const total = pieces.length + (handoffPiece ? 1 : 0);
  // piece k (k ≥ 1) is built just before it's needed: the direction is from where you are and face at that moment
  const build = (k: number): string => {
    if (k < pieces.length) {
      const m = mentions[k - 1];
      const phrase = lastFix && level.level === "street" ? inlineDirection(lastFix, m.places, headingNow()) : "";
      return withDirection(pieces[k], phrase);
    }
    askRoute(item);
    const h = handoffFor(item);
    if (!h || !item.routeSteps || !lastFix || level.level !== "street") return "";
    return routeSentence(h.name, item.routeSteps, lastFix, headingNow());
  };
  spoken.set(item.key, Date.now());
  if (item.place) spokenNames.set(item.place.name.toLowerCase(), Date.now());
  recordDiagnostic("playback.start", { item, fix: lastFix, level, rate: s.rate, silent, queue: s.queue.map(i => i.key) });
  set({ now: item, last: item, paused: false, plays: s.plays + 1 });
  if (__DEV__) console.log(`[narrate] ${silent ? "(silent) " : ""}${item.queuedDist != null ? Math.round(item.queuedDist) + "m→" + Math.round(item.startDist ?? 0) + "m " : ""}${item.subtitle}${mentions.length ? ` · names ${mentions.map((m) => m.name).join(", ")}` : ""}`);
  const generation = ++playbackGeneration;
  // one voice per part: while Kokoro is still loading (just after launch) wait for it rather than open with the
  // system voice and switch mid-part; a first-launch download that takes longer gets the system voice for the part
  speechWork = speechWork.then(() => waitForVoice(VOICE_WAIT_MS)).then((kokoro) => {
    if (generation !== playbackGeneration || s.paused) return;
    speakPieces(kokoro, generation, pieces[0], build, total, (k) => pieces.slice(k + 1).join(""), () => { if (generation === playbackGeneration) next(); });
  }).catch(() => { if (generation === playbackGeneration) next(); });
}

/**
 * Builds the pieces into the transcript and speaks it a whole sentence at a time: a voice given half a sentence ("For a
 * meal, Amber India") ends it as if it were finished and pauses, so a piece's unfinished sentence waits for the next
 * piece. The next piece is built when the voice is about 10 words from the end of what it has (each word is reported
 * as it's reached), or straight away when there's nothing whole to say yet, and queued behind it without a gap.
 * Engines that don't report words build it when the speech ends. `finished` fires once everything has been said.
 */
function speakPieces(kokoroVoice: boolean, gen: number, first: string, build: (k: number) => string, total: number, restAfter: (k: number) => string, finished: () => void) {
  let prepared = 0; // pieces up to this index have been built into the transcript
  const pieceEnd: number[] = []; // where each piece ends in the transcript
  let queuedTo = 0; // the transcript up to here has been given to the voice
  let pending = 0; // sentences given to the voice that it hasn't finished
  let over = false;
  let era = 0; // a speed change restarts the speech; callbacks from before it are ignored
  let cur = { k: 0, text: "", offset: 0 }; // what the voice is saying
  const live = (e: number) => gen === playbackGeneration && e === era;
  const all = () => s.line?.text ?? "";
  const append = (text: string, k: number) => {
    // the transcript holds the story so far, so a piece that starts mid-sentence still shows its whole sentence
    if (k === 0) set({ line: { text, at: 0, rest: restAfter(0) } });
    else {
      const prev = all();
      const gap = /\S$/.test(prev) && /^[^\s,.;:!?…)\]"'’”]/.test(text) ? " " : ""; // a piece that starts a new sentence
      set({ line: { text: prev + gap + text, at: s.line?.at ?? 0, rest: restAfter(k) } });
    }
    pieceEnd[k] = all().length;
  };
  const prepareAfter = (k: number): void => {
    if (gen !== playbackGeneration || prepared > k) return;
    for (let j = k + 1; j < total; j++) {
      prepared = j;
      const text = build(j);
      if (text.trim()) { append(text, j); return flush(j); }
    }
    prepared = total;
    flush(total);
  };
  const finish = () => {
    if (over || pending || prepared < total || queuedTo < all().trimEnd().length) return;
    recordDiagnostic("playback.complete", { key: s.now?.key, text: all(), fix: lastFix });
    over = true;
    finished();
  };
  /** Give the voice the transcript's whole sentences not yet said (all of it once the last piece is built). */
  const flush = (k: number): void => {
    const end = prepared >= total ? all().length : lastSentenceEnd(all(), queuedTo);
    const text = all().slice(queuedTo, end);
    if (!text.trim()) return prepared >= total ? finish() : prepareAfter(k);
    const offset = queuedTo;
    queuedTo = end;
    say(text, offset, k);
  };
  /** Speak `text`, which starts at `offset` in the transcript; `k` is the last piece it includes. */
  const say = (spaced: string, start: number, k: number) => {
    const lead = spaced.length - spaced.trimStart().length;
    const text = spaced.trim(), offset = start + lead;
    recordDiagnostic("playback.sentence", { key: s.now?.key, text, offset, rate: s.rate, fix: lastFix, voice: kokoroVoice ? "Kokoro" : "System", silent });
    const e = era;
    pending++;
    if (pending === 1) cur = { k, text, offset };
    if (__DEV__) console.log(`[narrate]   ${offset ? "…" : ""}${text}`);
    const nearAt = lastWordsStart(text);
    const reached = (at: number) => {
      if (!live(e) || !s.line) return;
      cur = { k, text, offset };
      set({ line: { ...s.line, at: offset + at } });
    };
    const done = () => {
      if (!live(e)) return;
      pending--;
      prepareAfter(k); // no word reports: build the next piece now
      finish();
    };
    const kokoro = kokoroVoice && speakKokoro(text, {
      speed: s.rate,
      onWord: (at) => { reached(at); if (at >= nearAt) prepareAfter(k); },
      onDone: done,
    });
    if (kokoro) { if (nearAt === 0) prepareAfter(k); return; }
    // the system voice, until Kokoro has downloaded
    if (silent) { // simulator testing: no audio, each piece "plays" for its spoken length, sped up
      const ms = (n: number) => (n / 2.6) * 1000 / SILENT_SPEEDUP / s.rate;
      const words = text.split(/\s+/).filter(Boolean).length;
      // stand-in for the engine's word reports, so the transcript moves
      for (const m of text.matchAll(/\S+/g)) {
        const i = m.index ?? 0;
        setTimeout(() => reached(i), ms(text.slice(0, i).split(/\s+/).filter(Boolean).length));
      }
      setTimeout(() => { if (live(e)) prepareAfter(k); }, ms(Math.max(0, words - 10)));
      setTimeout(() => { if (!s.paused) done(); }, Math.max(300, ms(words)));
      return;
    }
    Speech.speak(text, { voice, rate: (s.voiceQuality === "Default" ? 0.96 : 1.0) * s.rate, useApplicationAudioSession: true,
      onBoundary: ((ev: { charIndex: number }) => { reached(ev.charIndex); if (live(e) && ev.charIndex >= nearAt) prepareAfter(k); }) as any,
      onDone: done, onError: done });
    if (nearAt === 0) prepareAfter(k); // ten words or fewer: build the next piece right away
  };
  // a new speed takes effect at once: the speech starts again from the word the voice is on
  respeak = () => {
    if (gen !== playbackGeneration || s.paused || over) return;
    const { k, text, offset } = cur;
    let from = Math.max(0, Math.min(text.length, (s.line?.at ?? offset) - offset));
    while (from > 0 && /\S/.test(text[from - 1])) from--;
    era++;
    pending = 0;
    prepared = k; // the pieces after it are built again, from where you are by then
    queuedTo = offset + from;
    if (s.line) set({ line: { text: s.line.text.slice(0, pieceEnd[k]), at: queuedTo, rest: restAfter(k) } });
    stopKokoro();
    speechWork = speechWork.then(() => Speech.stop()).catch(() => {}).then(() => {
      if (gen === playbackGeneration && !s.paused) flush(k);
    });
  };
  append(first, 0);
  flush(0);
}
let respeak: (() => void) | null = null;

function tooFar(item: Item): boolean {
  if (!item.place || !lastFix) return false;
  if (item.story && item.tileId === lastGuide?.tile_id) return false; // the block's story is told whole while you're on it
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
  if (!head) return set({ now: null, line: null, queue: queue.slice(1) });
  set({ queue: queue.slice(1) });
  play(head);
}

function enqueue(item: Item, where: "front" | "back" = "back") {
  recordDiagnostic("playback.enqueue_attempt", { item, where, fix: lastFix });
  if (recentlySpoken(item.key) || s.now?.key === item.key) return;
  if (item.place && !item.story) {
    const name = item.place.name.toLowerCase();
    const t = spokenNames.get(name);
    if ((t && Date.now() - t < NAME_REPEAT_MS) || s.now?.place?.name.toLowerCase() === name) return;
  }
  if (item.place && lastFix) item.queuedDist = distanceM(lastFix, item.place);
  if (tooFar(item)) return;
  const existing = s.queue.findIndex((queued) => queued.key === item.key ||
    (!item.story && !queued.story && item.place && queued.place?.name.toLowerCase() === item.place.name.toLowerCase()));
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
  key: `place:${p.id}`, title: p.name, subtitle: p.category, body: p.narration || stripMarkers(p.description), place: { lat: p.lat, lng: p.lng, name: p.name, height_m: p.height_m },
});

/** A block's narrative as queue items, in order. */
function storyItems(guide: TileGuide): Item[] {
  const parts = guide.story ?? [];
  const byId = new Map(guide.places.map((p) => [p.id, p]));
  return parts.map((part, i) => {
    const p = part.place_id ? byId.get(part.place_id) : undefined;
    return {
      key: `story:${guide.tile_id}:${i}`, tileId: guide.tile_id, story: true, body: part.text,
      title: p?.name ?? guide.area?.name ?? "This block",
      subtitle: `Block story · part ${i + 1}`,
      place: p ? { lat: p.lat, lng: p.lng, name: p.name, height_m: p.height_m } : undefined,
    };
  });
}
// A narrative still being written streams in part by part; each new part is queued as it arrives.
const queuedParts = new Map<string, number>(); // tile -> parts queued so far
const storyStarted = (tileId: string) => queuedParts.has(tileId);
const enteredAt = new Map<string, number>();
const fellBack = new Set<string>(); // blocks narrated the quick way because no story came
const FALLBACK_MS = 25_000; // no story this long after entering a block (server trouble): narrate its places instead
function queueNewParts(guide: TileGuide) {
  const n = queuedParts.get(guide.tile_id) ?? 0;
  const items = storyItems(guide);
  if (items.length <= n) return;
  queuedParts.set(guide.tile_id, items.length);
  const heard = (name: string) => Date.now() - (spokenNames.get(name.toLowerCase()) ?? 0) < NAME_REPEAT_MS;
  for (const item of items.slice(n)) {
    if (fellBack.has(guide.tile_id) && item.place && heard(item.place.name)) continue; // already told the quick way
    enqueue(item);
  }
}
/** Worth a story: the server's notable tier, or an on-demand place once written (or with a Wikipedia-length text). */
export function narratable(p: GuidePlace): boolean {
  if (!p.narration) return false;
  const tier = p.tier ?? (p.importance >= 3 ? "notable" : "minor");
  if (tier === "minor") return false;
  if (p.notability != null && p.notability < NARRATE_MIN_SCORE) return false;
  return !p.unresearched || p.narration.length >= STORY_MIN_CHARS;
}

/** Call on every fix and whenever the current block's guide changes. */
export function narrateFor(fix: Fix | null, guide: TileGuide | undefined) {
  if (!fix) return;
  lastFix = fix;
  if (guide) { lastGuide = guide; guides.set(guide.tile_id, guide); }

  // 1) prune queued places you've walked away from (the one playing is never cut for that alone)
  const kept = s.queue.filter((i) => !tooFar(i));
  if (kept.length !== s.queue.length) set({ queue: kept });
  if (!guide) return;

  // 2) entering a block: forget the old block's queue
  if (!introducedBlocks.has(guide.tile_id)) {
    introducedBlocks.add(guide.tile_id);
    enteredAt.set(guide.tile_id, Date.now());
    const stay = s.queue.filter((i) => i.story ? i.tileId === guide.tile_id : i.place ? distanceM(fix, i.place) <= KEEP_ON_NEW_BLOCK_M : i.tileId === guide.tile_id);
    if (stay.length !== s.queue.length) {
      if (__DEV__) console.log(`[narrate] dropped ${s.queue.length - stay.length} queued from previous block`);
      set({ queue: stay });
    }
  }

  // 2a) the block's story, queued part by part as it streams in
  if (guide.story?.length) {
    if (!storyStarted(guide.tile_id) && fellBack.has(guide.tile_id)) set({ queue: s.queue.filter((i) => i.story || !i.place) });
    queueNewParts(guide);
  } else if (!fellBack.has(guide.tile_id) && (!guide.draft || Date.now() - (enteredAt.get(guide.tile_id) ?? 0) > FALLBACK_MS)) {
    // no story (an old guide, or the story call failed): a short intro and the most notable places
    fellBack.add(guide.tile_id);
    if (!guide.draft && guide.tile_narration) {
      enqueue({ key: `tile:${guide.tile_id}`, tileId: guide.tile_id, title: "This block", subtitle: "About this block", body: guide.tile_narration });
    }
    const top = guide.places
      .filter((p) => narratable(p) && distanceM(fix, p) <= DROP_FAR_M)
      .sort((a, b) => (b.notability ?? b.importance * 15) - (a.notability ?? a.importance * 15) || distanceM(fix, a) - distanceM(fix, b))
      .slice(0, TOP_N);
    for (const p of top) enqueue(placeItem(p));
  }

  // A block's narrative is a story: it plays in the order it was written, never reordered or cut by where you walk.
  if (storyStarted(guide.tile_id)) return;

  // 3) no narrative yet (the quick fallback): a notable place within SNAP_M goes to the front.
  //    A poor fix, or being up in a building, snaps to nothing.
  if ((fix.acc != null && fix.acc > SNAP_ACC_M) || level.level !== "street") return;
  const near = guide.places
    .map((p) => ({ p, d: distanceM(fix, p) }))
    .filter((x) => x.d <= SNAP_M)
    .sort((a, b) => b.d - a.d); // farthest first so the nearest ends up at the very front
  for (const { p } of near) if (narratable(p)) enqueue(placeItem(p), "front");

  // 4) switch only when you've left the place playing (it was in range, or you've walked 20 m further from it)
  //    and a new notable place is in snapping range
  const now = s.now;
  const head = s.queue[0];
  const left = now?.place && distanceM(fix, now.place) > SNAP_M
    && ((now.startDist ?? Infinity) <= SNAP_M || distanceM(fix, now.place) >= (now.startDist ?? 0) + 20);
  if (left && now?.place && head?.place && distanceM(fix, head.place) <= SNAP_M) {
    if (__DEV__) console.log(`[narrate] switch ${now.title} → ${head.title}`);
    stopSpeech();
    set({ now: null, line: null, paused: false });
    next();
  }
}

/** Called by the barometer tracker when you go up into a building, down below the street, or back. */
export function setLevel(next: LevelState) {
  if (__DEV__ && next.level !== level.level) console.log(`[narrate] level ${next.level} ${next.rise.toFixed(1)} m`);
  level = next;
}

// ---------------------------------------------------------------- controls

/** Play a place now (play button in the sheet). */
export function playPlace(p: GuidePlace) {
  spoken.set(`place:${p.id}`, Date.now());
  spokenNames.set(p.name.toLowerCase(), Date.now());
  stopSpeech();
  set({ queue: s.queue.filter((i) => i.key !== `place:${p.id}`) });
  play(placeItem(p));
}

export async function togglePause() {
  recordDiagnostic("playback.pause_toggle", { key: s.now?.key, wasPaused: s.paused, fix: lastFix });
  if (!s.now) return replay(); // finished: play it again
  if (voiceStatus().state === "ready") {
    if (s.paused) { await resumeKokoro(); set({ paused: false }); }
    else { await pauseKokoro(); set({ paused: true }); }
  } else if (s.paused) { await Speech.resume(); set({ paused: false }); }
  else { await Speech.pause(); set({ paused: true }); }
}

/** Start the current story over. */
export function replay() {
  const item = s.now ?? s.last;
  if (!item) return;
  stopSpeech();
  play(item);
}

export const RATES = [1, 1.25, 1.5] as const;
/** Next speaking speed, from the word being said. */
export function cycleRate() {
  set({ rate: RATES[(RATES.indexOf(s.rate as (typeof RATES)[number]) + 1) % RATES.length] });
  recordDiagnostic("playback.rate", { rate: s.rate });
  respeak?.();
}

export function skip() {
  stopSpeech();
  set({ now: null, last: null, line: null, paused: false });
  next();
}

/** Drop what's playing and everything queued. */
export function clearQueue() {
  stopSpeech();
  set({ now: null, last: null, line: null, queue: [], paused: false });
}

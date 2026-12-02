import { recordDiagnostic } from "./diagnostics";
import { setAudioModeAsync } from "expo-audio";
import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { bearing, distanceM, type Fix, type LatLng } from "../../shared/geo";
import type { GuidePlace, Handoff, RouteStep, TileGuide } from "../../shared/types";
import { HANDOFF_PREFIX } from "../../shared/types";
import { findMentions, HANDOFF_PHRASES, partSubjects, inlineDirection, lastSentenceEnd, lastWordsStart, type Mention, routeSentence, splitAt, withHandoffPhrase, cueSentence, withCues, BANKED_CUES, splitCues } from "./inline";
import type { LevelState } from "./level";
import { stripMarkers } from "../../shared/icons";
import { sentences } from "../../shared/speech";
import { activeAreaId, getArea } from "../../shared/areas";
import { getSetting, setSetting } from "./cache";
import { cueDirection, leaveDistance, meanCourse, Relevance, sector, type Subject, type Wall } from "../../shared/subject";
import { getCompassHeading } from "./location";
import { checkVoice, prefetchSpeech, loadVoice, onVoiceLost, onVoiceStatus, pauseKokoro, resumeKokoro, setKokoroRate, speakKokoro, stopKokoro, voiceStatus, VOICE_LABEL } from "./voice";

// Everything here runs on the phone, no AI and no network:
//  - each block has one narrative, told in parts (TileGuide.story), written before you arrive: entering the block queues all of it
//  - where things are is said inside the narrative: after the first mention of a place on the block in a part, the phone
//    adds where it is from you ("…at Torvehallerne, to your right, the stalls…"). The part is spoken in pieces split at
//    those names, and each direction is worked out about 10 words before its name is reached, so it fits where you are then
//  - a narrative may end "There will be more action at X." (a notable place up to 3 blocks away), said in one of
//    HANDOFF_PHRASES (random, never the same twice in a row): the phone asks the
//    server for Apple Maps walking directions when that part starts and adds "To get to X, turn to your right and…"
//  - up in a building (or below the street) none of this is added: the narrative plays as written
//  - the narrative plays in the order it was written: walking near a place doesn't reorder it. Each part is about its
//    subjects (its place and the places it names, by building outline when known); once you've clearly walked away from
//    all of them, the part stops and the story's later parts about them are dropped (Relevance in shared/subject.ts)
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
const NEAR_M = 10; // past this an opening says how far, so "to your right" never stands for something down the street
const BRIDGE_FROM_M = 30; // only bridge when the notable place is at least this far
const STORY_MIN_CHARS = 120; // an unwritten place needs at least a Wikipedia-length text to be narrated
const NARRATE_MIN_SCORE = 15; // the top 20 of a sparse block is padded with ordinary shops; those get no story
const ANCHOR_REPEAT_MS = 10 * 60 * 1000; // a café opens at most one story every 10 minutes
const usedAnchors = new Map<string, number>();
const DROP_FAR_M = 120; // never start a place farther than this
const BEHIND_SKIP_M = 60; // don't start a place that's behind you and farther than this
const KEEP_ON_NEW_BLOCK_M = 70; // entering a new block clears older queued places unless they're this close
const REPEAT_CUE_MS = 12_000;
const DROP_AWAY_M = 30; // drop if you're this much farther than when it was queued

type Item = {
  key: string;
  title: string;
  subtitle: string;
  body: string;
  place?: { lat: number; lng: number; name: string; height_m?: number; footprint?: LatLng[] };
  relevance?: Relevance; // set when the part starts: ends it once you have left what it is about
  queuedDist?: number;
  startDist?: number;
  tileId?: string;
  story?: boolean; // part of a block story: stays queued while you're on the block, and isn't merged with other parts
  route?: Promise<RouteStep[] | null>; // walking route to the narrative's handoff place, asked for when the part starts
  routeSteps?: RouteStep[] | null;
  pinned?: boolean; // you chose it (reader seek, history, replay): walking away doesn't stop it
  startFrom?: number; // the sentence a seek left it at, played from when you press play
};
/** Where the voice is in the story on screen: which part, which of its sentences, how far through that sentence. */
export type ReaderPos = { part: number; sentence: number; frac: number };
/** A story that played, for the reader's swipe back and forward: a block story by its block, anything else as it was. */
export type HistEntry = { id: string; title: string; tileId?: string; item?: Item };
const HISTORY_MAX = 30;
/** `line` is the piece being spoken and how far into it the voice is (character index), for the on-screen transcript. */
type NState = {
  now: Item | null; queue: Item[]; paused: boolean; voiceName: string; voiceQuality: string;
  /** `rest`: the part's remaining text, not yet built into `text` (shown greyed so the whole part can be read) */
  line: { text: string; at: number; rest?: string } | null; rate: number;
  plays: number; // goes up each time a story starts or is replayed
  /** the last story told; it stays in the player after it ends so you can replay it */
  last: Item | null;
  /** where the voice is in `now` (or where a seek left it); null before it starts */
  pos: ReaderPos | null;
  /** the stories that played, oldest first, and which one is on screen */
  history: HistEntry[]; histAt: number;
  /** the Sprinter is being held or dragged: the audio waits */
  scrubbing: boolean;
};

let s: NState = { now: null, queue: [], paused: false, voiceName: VOICE_LABEL, voiceQuality: "Kokoro", line: null, rate: 1, last: null, plays: 0, pos: null, history: [], histAt: -1, scrubbing: false };
const subs = new Set<() => void>();
// The player re-renders the transcript on every word. Off screen nobody sees it, so word-by-word updates (only `line`
// changed) wait; anything else still goes out, and coming back to the app shows the current state at once.
let onScreen = AppState.currentState !== "background"; // "unknown" at launch counts as on screen
const notify = () => subs.forEach((f) => f());
const set = (p: Partial<NState>) => {
  s = { ...s, ...p };
  if (onScreen || Object.keys(p).some((k) => k !== "line" && k !== "pos")) notify();
};
export const useNarrator = () => useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, () => s);

const spoken = new Map<string, number>();
const recentlySpoken = (key: string) => Date.now() - (spoken.get(key) ?? 0) < NAME_REPEAT_MS;
let playbackGeneration = 0;
let speechWork: Promise<unknown> = Promise.resolve();
// Pause/resume audio work runs one step at a time, in tap order; each step does what the latest tap asked for.
let pauseWork: Promise<unknown> = Promise.resolve();
// Paused by stopping the speech (the audio context wouldn't hold): resume speaks again from the word you were on.
let heldByStop = false;
let audioHeld = false; // what the audio was last told: held (paused) or playing

function stopSpeech() {
  recordDiagnostic("playback.stop", { key: s.now?.key, line: s.line, fix: lastFix });
  ++playbackGeneration;
  heldByStop = audioHeld = false;
  stopKokoro();
}
const spokenNames = new Map<string, number>(); // same-named places in neighbouring blocks (e.g. "Nørreport") are said once
const NAME_REPEAT_MS = 10 * 60 * 1000;
const introducedBlocks = new Set<string>();
let lastFix: Fix | null = null;
let lastGuide: TileGuide | undefined;
const guides = new Map<string, TileGuide>(); // latest guide per block, for the place names a part may mention
type RouteRequester = (from: LatLng, to: LatLng) => Promise<RouteStep[] | null>;
let routeRequester: RouteRequester | null = null;
export function setRouteRequester(fn: RouteRequester | null) { routeRequester = fn; }
// Up in a building (or below street level): no left/right or compass directions, and nothing snaps.
let level: LevelState = { level: "street", rise: 0 };

// ---------------------------------------------------------------- voice: Kokoro on the phone

// Silent mode: the simulator runs the narrator without sound (no audio in your headphones while testing).
let silent = false;
function onSimulator(): boolean {
  try { return require("expo-device").isDevice === false; } catch { return false; } // older builds lack expo-device
}
export async function initNarrator() {
  loadPause();
  if (__DEV__ && onSimulator()) { silent = true; console.log("[narrate] simulator: silent mode (no audio)"); }
  onVoiceStatus((v) => {
    if (v.state !== "ready") return;
    set({ voiceName: VOICE_LABEL, voiceQuality: "Kokoro" });
    if (s.now && !s.line && !s.paused) play(s.now);
    prefetchSpeech(BANKED_CUES); // the common direction cues, from the Mac
  });
  // the voice was repaired (dead audio after the background, an interruption, a stuck synthesis): what it was saying
  // was dropped, so say it again from the current word, now or, if you paused, when you resume
  onVoiceLost((why) => {
    recordDiagnostic("playback.voice_lost", { key: s.now?.key, why, paused: s.paused, at: s.line?.at });
    if (!s.now || !s.line) return;
    if (s.paused) { heldByStop = true; audioHeld = true; return; }
    respeak?.();
  });
  void loadVoice(silent);
  await setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: "duckOthers" }).catch(() => {});
}

// ---------------------------------------------------------------- direction phrase

// Which way you're facing. Looking at the screen: the way the phone points (compass). Phone in a pocket: the way you're
// walking (GPS course). Neither: the last direction seen in the past 30 s, so a brief gap doesn't fall back to compass points.
let lastHeading: { h: number; t: number } | null = null;
const HEADING_MEMORY_MS = 30_000;
// GPS course wobbles ±30° at walking pace, which would flip a cue between "to your left" and "behind you to the left",
// so it's averaged (circular mean) over the last few seconds of moving fixes.
const COURSE_WINDOW_MS = 8_000;
let courses: { h: number; t: number }[] = [];
function noteCourse(f: Fix) {
  const now = Date.now();
  courses = courses.filter((c) => now - c.t < COURSE_WINDOW_MS);
  if (f.heading != null && f.heading >= 0 && (f.speed ?? 0) >= 0.5) courses.push({ h: f.heading, t: now });
}
/** Test seam: forget the walking direction (and the last heading), as a fresh launch would. */
export function forgetHeading() { courses = []; lastHeading = null; }
function smoothedCourse(): number | null {
  const now = Date.now();
  return meanCourse(courses.filter((c) => now - c.t < COURSE_WINDOW_MS).map((c) => c.h));
}
function headingNow(): number | null {
  const course = smoothedCourse();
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
  return sector(b - h);
}
const cap = (t: string) => t[0].toUpperCase() + t.slice(1);
const said_ = (name: string) => name.replace(/[.\s]+$/, ""); // "Nørreport St." would end the sentence twice
const roundM = (d: number) => (d < 100 ? Math.round(d / 10) * 10 : Math.round(d / 50) * 50);

export function directionPhrase(you: Fix | LatLng, place: { lat: number; lng: number; name: string }): string {
  const d = distanceM(you, place);
  if (level.level !== "street") return ""; // indoors: the story starts without directions
  const acc = (you as Fix).acc;
  if (d <= AT_M && acc != null && acc <= AT_ACC_M) return `You're right at ${said_(place.name)}.`;
  if (d <= NEAR_M) return `${cap(relativeDirection(you, place))} is ${said_(place.name)}.`; // farther: always how far
  return `About ${roundM(d)} metres ${whereIs(you, place)}, is ${said_(place.name)}.`.replace(/^(About \d+ metres to the \w+),/, "$1");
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
  const lead = "Close by"; // a pin can't show whether a corner is in the way
  return `${cap(relativeDirection(you, anchor))} is ${said_(anchor.name)}. ${lead}, about ${roundM(d)} metres ${whereIs(you, place)}, is ${said_(place.name)}.`;
}

/** Tall things nearby are easiest to find by looking up. */
function lookUp(you: LatLng, place: { lat: number; lng: number; height_m?: number }): string {
  const h = place.height_m;
  if (level.level !== "street") return "";
  if (!h || h < 15 || distanceM(you, place) > 150) return "";
  return ` Look up: it rises about ${h < 100 ? Math.round(h) : Math.round(h / 10) * 10} metres.`;
}

// ---------------------------------------------------------------- queue

/** Building outlines that may stand between you and a place: the block's walls, and its places' own outlines. */
function wallsFor(tileId?: string): Wall[] {
  const g = (tileId && guides.get(tileId)) || lastGuide;
  return [...(g?.walls ?? []), ...(g?.places ?? []).flatMap((p) => (p.footprint ? [p.footprint] : []))];
}
function blockSpots(tileId?: string) {
  const g = (tileId && guides.get(tileId)) || lastGuide;
  return (g?.places ?? []).map((p) => ({ name: p.name, lat: p.lat, lng: p.lng, footprint: p.footprint }));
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

/**
 * A handoff phrase for this part: random, never the one used last time; the same one if the part is played again, or
 * if its audio was fetched ahead with the rest of the story.
 */
let lastHandoff = -1;
const handoffChoice = new Map<string, number>(); // part key -> phrase
function handoffPhrase(item: Item): number {
  let i = handoffChoice.get(item.key);
  if (i == null) {
    do i = Math.floor(Math.random() * HANDOFF_PHRASES.length); while (i === lastHandoff);
    handoffChoice.set(item.key, i);
    lastHandoff = i;
  }
  return i;
}
/** What a part says: icon markers are for reading, not speaking; "There will be more action at X." (how the story
 *  marks its handoff) is said in one of many ways. */
function spokenBody(item: Item): string {
  const written = stripMarkers(item.body);
  return item.story && written.includes(HANDOFF_PREFIX) ? withHandoffPhrase(written, HANDOFF_PREFIX, handoffPhrase(item)) : written;
}
/** Every sentence of the block story `item` is part of, after it (the parts written so far). */
function restOfStory(item: Item): string[] {
  const g = item.tileId ? guides.get(item.tileId) : undefined;
  const parts = g ? storyItems(g) : [];
  const at = parts.findIndex((x) => x.key === item.key);
  return parts.slice(at + 1).flatMap((x) => sentences(spokenBody(x)).map((t) => t.text));
}

// ---------------------------------------------------------------- a pause you made holds for this block
//
// A pause you made is kept until you press play, or until you've clearly walked into another block with another
// summary: then that block's story may start by itself. Nothing else lifts it: not the app going to the background
// or coming back, the phone locking, a reconnect, the guide being sent again or a new story part, a repaired voice, a
// research grid cell, GPS jitter at a street, nor iOS ending the app while it was paused (it's saved on the phone: on
// 24 Nov iOS closed the paused app in the background, and the relaunch started the story again).
type PauseScope = { area: string | null; summary: string; lat: number; lng: number; at: number };
const PAUSE_KEY = "user_pause";
const RELEASE_FIXES = 2; // precise fixes in the new block, one after another
const RELEASE_ACC_M = 25;
let userPause: PauseScope | null = null;
let releaseRun: { area: string; n: number } | null = null;
let confirmedArea: string | null = null;
const isBlock = (id?: string | null) => !!id && id.startsWith("block-");
const summaryOf = (g?: TileGuide) => (g?.summary || g?.tile_narration || g?.area?.name || "").trim();
function savePause(p: PauseScope | null) {
  userPause = p;
  releaseRun = null;
  try { setSetting(PAUSE_KEY, p ? JSON.stringify(p) : null); } catch { /* kept in memory at least */ }
}
function loadPause() {
  try { const v = getSetting(PAUSE_KEY); userPause = v ? (JSON.parse(v) as PauseScope) : null; } catch { userPause = null; }
  if (userPause) recordDiagnostic("playback.pause_restored", { scope: userPause });
}
/** You paused: remember which block (and its summary) that was. */
function notePause() {
  const item = s.now;
  const tile = item?.tileId ?? lastGuide?.tile_id ?? null;
  // the block you're standing in, not the one the story is about: walking on, a story often still plays from the block
  // behind you, and scoping the pause to that one let the next two fixes lift it a second after you paused
  const here = lastFix ? activeAreaId(lastFix, confirmedArea) : null;
  const area = isBlock(here) ? here : isBlock(tile) ? tile : null;
  const g = (area && guides.get(area)) || lastGuide;
  confirmedArea = area; // your side of the street, kept through GPS jitter from here on
  savePause({ area, summary: summaryOf(g), lat: lastFix?.lat ?? 0, lng: lastFix?.lng ?? 0, at: Date.now() });
  recordDiagnostic("playback.user_pause", { scope: userPause, key: item?.key });
}
/** Lifts your pause once you're confirmed in another block with another summary. Returns true if it was lifted. */
function checkPauseRelease(fix: Fix, guide: TileGuide | undefined): boolean {
  if (!userPause) return false;
  const area = activeAreaId(fix, confirmedArea); // keeps your side of a street through jitter
  if (fix.acc == null || fix.acc > RELEASE_ACC_M || !isBlock(area) || area === userPause.area) { releaseRun = null; return false; }
  releaseRun = releaseRun?.area === area ? { area, n: releaseRun.n + 1 } : { area, n: 1 };
  if (releaseRun.n < RELEASE_FIXES) return false;
  confirmedArea = area;
  const g = guides.get(area) ?? (guide?.tile_id === area ? guide : undefined);
  if (!g) return false; // its summary isn't known yet: can't tell it's another one
  const summary = summaryOf(g);
  if (!summary || summary === userPause.summary) return false;
  if (!userPause.area && distanceM(fix, userPause) < 60) return false; // paused on an unmapped spot: walk on clearly
  recordDiagnostic("playback.pause_released", { from: userPause, to: area });
  savePause(null);
  return true;
}

function play(item: Item, manual = false, from = item.startFrom ?? 0) {
  if (!manual && userPause) {
    // nothing starts by itself while your pause holds: it's shown, paused, for you to start
    recordDiagnostic("playback.held_by_pause", { key: item.key, scope: userPause });
    if (s.line) return;
    set({ now: item, line: null, paused: true, pos: { part: partOf(item), sentence: from, frac: 0 } });
    item.startFrom = from || undefined;
    return;
  }
  if (voiceStatus().state !== "ready") {
    // Keep only the selected item pending. Nothing is synthesized, marked spoken or timed out.
    set({ now: item, line: null, paused: false, pos: { part: partOf(item), sentence: from, frac: 0 } });
    item.startFrom = from || undefined;
    void loadVoice(silent);
    return;
  }
  item.startFrom = undefined;
  const handoffPiece = !!item.story && stripMarkers(item.body).includes(HANDOFF_PREFIX);
  // a seek starts the part at one of its sentences: the voice says it from there
  const whole = spokenBody(item), written = sentences(whole);
  const start = Math.max(0, Math.min(from, written.length - 1));
  const body = start > 0 ? whole.slice(written[start].at) : whole;
  const street = level.level === "street" && !!lastFix;
  // a story part is spoken in pieces, split right after each place it names; the quick fallback opens with where it is
  const mentions: Mention[] = item.story && street ? findMentions(body, blockSpots(item.tileId), { repeats: true }) : [];
  const pieces = splitAt(body, mentions);
  let lead = 0; // sentences said before the written text (a place's opening line): not on the reader's page
  if (!item.story && item.place && lastFix && start === 0) {
    item.startDist = distanceM(lastFix, item.place);
    const opening = `${openingFor(lastFix, item.place)}${lookUp(lastFix, item.place)}`.trim();
    lead = sentences(opening).length;
    pieces[0] = `${opening} ${pieces[0]}`.trim();
  }
  if (handoffPiece) askRoute(item);
  // The Mac's audio, asked for now so it's here before it's said: this part, and with it the rest of the block's story
  // (sentences already held aren't asked for again). Two requests sent together, one radio wake-up: this part comes
  // back on its own, so it's never held up by the rest when the Mac still has to make some of it.
  prefetchSpeech(sentences(pieces.join("")).map((x) => x.text));
  if (item.story) prefetchSpeech(restOfStory(item));
  const total = pieces.length + (handoffPiece ? 1 : 0);
  // piece k (k ≥ 1) is built just before it's needed (about 10 words before the audio queued so far runs out): the
  // direction is from where you are and face at that moment, never one worked out when the story started
  const cues = new Map<string, { direction: string; at: number }>(); // last cue said per place in this part
  // a cue is its own sentence after the one naming the place; one naming two places waits for its end with both
  let waiting: { name: string; phrase: string }[] = [];
  const cueTexts = new Set<string>();
  const build = (k: number): string => {
    if (k < pieces.length) {
      const m = mentions[k - 1];
      let phrase = lastFix && level.level === "street" ? inlineDirection(lastFix, m.places, headingNow(), wallsFor(item.tileId)) : "";
      const key = m.name.toLowerCase(), before = cues.get(key);
      // a later mention only gets a cue if the place has moved to another side of you, and not more than every 12 s
      // (with no heading now, a compass point can't be compared with the earlier "to your left": that's no change of side)
      if (m.repeat && before && (headingNow() == null || cueDirection(phrase) === before.direction || Date.now() - before.at < REPEAT_CUE_MS)) phrase = "";
      if (phrase) cues.set(key, { direction: cueDirection(phrase), at: Date.now() });
      recordDiagnostic("playback.cue", { key: item.key, name: m.name, repeat: !!m.repeat, phrase, fix: lastFix, heading: headingNow() });
      if (phrase) waiting.push({ name: m.name, phrase });
      const lines = waiting.length === 1 ? [cueSentence(waiting[0].phrase)] : waiting.map((c) => `${cap(said_(c.name))} is ${c.phrase}.`);
      const { text, carried } = withCues(pieces[k], lines);
      if (!carried.length) { lines.forEach((t) => cueTexts.add(t)); waiting = []; }
      return text;
    }
    askRoute(item);
    const h = handoffFor(item);
    if (!h || !item.routeSteps || !lastFix || level.level !== "street") return "";
    return routeSentence(h.name, item.routeSteps, lastFix, headingNow());
  };
  item.relevance = item.pinned ? undefined : new Relevance(subjectsFor(item));
  if (lastFix) item.relevance?.update(lastFix);
  const part = partOf(item), count = written.length;
  // the transcript position the voice reports, as the reader's sentence: cue sentences and the opening aren't written
  posOf = (P: number) => {
    const ss = sentences(s.line?.text ?? "");
    let n = 0, cur = -1;
    for (let i = 0; i < ss.length && ss[i].at <= P; i++) { cur = i; if (!cueTexts.has(ss[i].text)) n++; }
    if (cur < 0) return { part, sentence: start, frac: 0 };
    const isCue = cueTexts.has(ss[cur].text);
    const sentence = Math.max(0, Math.min(count - 1, start + n - 1 - lead));
    const frac = isCue || n - 1 < lead ? 0 : Math.max(0, Math.min(1, (P - ss[cur].at) / Math.max(1, ss[cur].text.length)));
    return { part, sentence, frac };
  };
  noteHistory(item);
  spoken.set(item.key, Date.now());
  if (item.place) spokenNames.set(item.place.name.toLowerCase(), Date.now());
  recordDiagnostic("playback.start", { item, fix: lastFix, level, rate: s.rate, silent, queue: s.queue.map(i => i.key) });
  set({ now: item, last: item, paused: false, plays: s.plays + 1, pos: { part, sentence: start, frac: 0 } });
  if (__DEV__) console.log(`[narrate] ${silent ? "(silent) " : ""}${item.queuedDist != null ? Math.round(item.queuedDist) + "m→" + Math.round(item.startDist ?? 0) + "m " : ""}${item.subtitle}${mentions.length ? ` · names ${mentions.map((m) => m.name).join(", ")}` : ""}`);
  const generation = ++playbackGeneration;
  speechWork = speechWork.then(() => {
    if (generation !== playbackGeneration || s.paused) return;
    speakPieces(generation, pieces[0], build, total, cueTexts, (k) => pieces.slice(k + 1).join(""), () => { if (generation === playbackGeneration) next(); });
  }).catch(() => { if (generation === playbackGeneration) next(); });
}

/**
 * Builds the pieces into the transcript and speaks it a whole sentence at a time: a voice given half a sentence ("For a
 * meal, Amber India") ends it as if it were finished and pauses, so a piece's unfinished sentence waits for the next
 * piece. The next piece is built when the voice is about 10 words from the end of what it has (each word is reported
 * as it's reached), or straight away when there's nothing whole to say yet, and queued behind it without a gap.
 * Engines that don't report words build it when the speech ends. `finished` fires once everything has been said.
 */
function speakPieces(gen: number, first: string, build: (k: number) => string, total: number, cueTexts: Set<string>, restAfter: (k: number) => string, finished: () => void) {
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
    // each direction cue goes to the voice on its own, so it can be played as a clip
    // (all of them first: building the next piece now would hand its sentence over ahead of this one's cue)
    let from = 0;
    handing = true;
    for (const part of splitCues(text, cueTexts)) {
      if (part.trim()) say(part, offset + from, k, cueTexts.has(part.trim()));
      from += part.length;
    }
    handing = false;
    if (prepareDue) { prepareDue = false; prepareAfter(k); }
  };
  let handing = false, prepareDue = false;
  /** Speak `text`, which starts at `offset` in the transcript; `k` is the last piece it includes. */
  const say = (spaced: string, start: number, k: number, clip = false) => {
    const lead = spaced.length - spaced.trimStart().length;
    const text = spaced.trim(), offset = start + lead;
    recordDiagnostic("playback.sentence", { key: s.now?.key, text, offset, rate: s.rate, fix: lastFix, voice: "Kokoro", silent });
    const e = era;
    pending++;
    if (pending === 1) cur = { k, text, offset };
    if (__DEV__) console.log(`[narrate]   ${offset ? "…" : ""}${text}`);
    const nearAt = lastWordsStart(text);
    const reached = (at: number) => {
      if (!live(e) || !s.line) return;
      cur = { k, text, offset };
      set({ line: { ...s.line, at: offset + at }, pos: posOf?.(offset + at) ?? s.pos });
    };
    const done = () => {
      if (!live(e)) return;
      pending--;
      prepareAfter(k); // no word reports: build the next piece now
      finish();
    };
    const kokoro = speakKokoro(text, {
      // a cue clip is too short to time the next piece by: the sentence before it already did
      onWord: (at) => { reached(at); if (!clip && at >= nearAt) prepareAfter(k); },
      onDone: done,
    });
    if (kokoro) { if (nearAt === 0 && !clip) { if (handing) prepareDue = true; else prepareAfter(k); } return; }
    // A readiness loss must never route narration to another voice.
    recordDiagnostic("playback.voice_unavailable", { key: s.now?.key, status: voiceStatus() });
    stopSpeech();
    set({ line: null });
  };
  // paused by stopping: reports from the stopped audio (its words, its end) no longer count
  invalidate = () => { era++; };
  // speak again from the word the voice is on (resuming a pause that had to stop the audio, or a repaired voice)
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
    speechWork = speechWork.then(() => {
      if (gen === playbackGeneration && !s.paused) flush(k);
    });
  };
  append(first, 0);
  flush(0);
}
let respeak: (() => void) | null = null;
let invalidate: (() => void) | null = null;
let posOf: ((transcriptAt: number) => ReaderPos) | null = null;
/** Which part of its block story an item is (0 for anything else). */
const partOf = (item: Item) => (item.story ? Number(item.key.split(":").pop()) || 0 : 0);

/** What a part is about (partSubjects): a standalone place is just itself. */
function subjectsFor(item: Item): Subject[] {
  if (!item.story || !item.tileId) return item.place ? [item.place] : [];
  const g = guides.get(item.tileId);
  const items = g ? storyItems(g) : [item];
  const i = Math.max(0, items.findIndex((x) => x.key === item.key));
  const parts = items.map((x) => ({ text: stripMarkers(x.body), place: x.place }));
  return partSubjects(parts, i, blockSpots(item.tileId), getArea(item.tileId), lastFix);
}
/** Still near enough to something this queued part is about. */
function stillNear(item: Item, fix: LatLng): boolean {
  if (item.pinned) return true;
  const m = new Relevance(subjectsFor(item)).distance(fix);
  return !m || m.d <= leaveDistance(m);
}

/** You've clearly walked away from what's playing: stop it now (even before the next block's story is ready). */
function checkRelevance(fix: Fix) {
  const now = s.now;
  if (!now?.relevance || !s.line || s.paused) return;
  if (!now.relevance.update(fix)) return;
  const queue = s.queue.filter((i) => !(i.story && i.tileId === now.tileId) || stillNear(i, fix));
  recordDiagnostic("playback.left_subject", { key: now.key, fix, distance: now.relevance.distance(fix)?.d, dropped: s.queue.length - queue.length });
  if (__DEV__) console.log(`[narrate] left ${now.title}: stopped, ${s.queue.length - queue.length} later parts dropped`);
  stopSpeech();
  set({ now: null, line: null, queue });
  next();
}

function tooFar(item: Item): boolean {
  if (!item.place || !lastFix || item.pinned) return false;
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
  key: `place:${p.id}`, title: p.name, subtitle: p.category, body: p.narration || stripMarkers(p.description), place: { lat: p.lat, lng: p.lng, name: p.name, height_m: p.height_m, footprint: p.footprint },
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
      place: p ? { lat: p.lat, lng: p.lng, name: p.name, height_m: p.height_m, footprint: p.footprint } : undefined,
    };
  });
}
// A narrative is queued whole, once written (see narrateFor); parts already queued aren't queued again.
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
  noteCourse(fix);
  if (guide) { lastGuide = guide; guides.set(guide.tile_id, guide); }
  if (checkPauseRelease(fix, guide)) {
    // you've walked into another block: what was paused is behind you, and the new block's story starts by itself
    stopSpeech();
    heldByStop = false; audioHeld = false;
    const area = confirmedArea;
    set({ now: null, line: null, paused: false, queue: s.queue.filter((i) => i.tileId === area) }); // only the new block's story
    next();
  }

  // 1) prune queued places you've walked away from (the one playing is never cut for that alone)
  const kept = s.queue.filter((i) => !tooFar(i));
  if (kept.length !== s.queue.length) set({ queue: kept });
  checkRelevance(fix);
  if (!guide) return;

  // A story waiting for its voice has not started; discard it when its block is left.
  if (s.now && !s.line && voiceStatus().state !== "ready" && ((s.now.story && s.now.tileId !== guide.tile_id) || tooFar(s.now))) {
    stopSpeech();
    set({ now: null, line: null, paused: false });
  }

  // 2) entering a block: forget the old block's queue
  if (!introducedBlocks.has(guide.tile_id)) {
    introducedBlocks.add(guide.tile_id);
    enteredAt.set(guide.tile_id, Date.now());
    // a story you went back to (swiped or dragged to) is finished first; this block's story queues behind it
    const stay = s.queue.filter((i) => i.pinned || (i.story ? i.tileId === guide.tile_id : i.place ? distanceM(fix, i.place) <= KEEP_ON_NEW_BLOCK_M : i.tileId === guide.tile_id));
    if (stay.length !== s.queue.length) {
      if (__DEV__) console.log(`[narrate] dropped ${s.queue.length - stay.length} queued from previous block`);
      set({ queue: stay });
    }
  }

  // 2a) the block's story, once all of it is written: parts arrive as the server writes them (the opening in seconds,
  // the rest after its research, a minute or more later), and a story started early ran dry halfway and showed itself
  // being written. Until it's whole, the wait below covers the block with its places.
  const whole = !!guide.story?.length && !guide.draft && !guide.streaming;
  if (whole) {
    if (!storyStarted(guide.tile_id) && fellBack.has(guide.tile_id)) set({ queue: s.queue.filter((i) => i.story || !i.place) });
    queueNewParts(guide);
  } else if (!fellBack.has(guide.tile_id) && ((!guide.draft && !guide.streaming) || Date.now() - (enteredAt.get(guide.tile_id) ?? 0) > FALLBACK_MS)) {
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

  // A block's narrative is a story: it plays in the order it was written. Only walking away from a part's subjects cuts it.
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
  if (!s.paused && left && now?.place && head?.place && distanceM(fix, head.place) <= SNAP_M) {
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
  stopSpeech();
  set({ queue: s.queue.filter((i) => i.key !== `place:${p.id}`) });
  savePause(null); // you chose to play
  play(placeItem(p), true);
}

/**
 * Pause or resume. The state flips at once (a second quick tap sees the first), so the button and the audio never
 * disagree; the audio follows in order. A pause is never left to the end of a sentence or passage: if the audio clock
 * can't be held in place, the speech is stopped and picked up from the current word on resume.
 */
export function togglePause(): Promise<unknown> {
  recordDiagnostic("playback.pause_toggle", { key: s.now?.key, wasPaused: s.paused, fix: lastFix });
  if (!s.now) { replay(); return Promise.resolve(); } // finished: play it again
  if (!s.line) {
    if (voiceStatus().state === "failed") { void loadVoice(silent); return Promise.resolve(); }
    set({ paused: !s.paused });
    if (s.paused) notePause(); else savePause(null);
    if (!s.paused && voiceStatus().state === "ready") play(s.now!, true);
    return Promise.resolve();
  }
  const pausing = !s.paused;
  set({ paused: pausing });
  if (pausing) notePause(); else savePause(null);
  return audioFollow();
}

/** The audio is held while you've paused or while you hold the Sprinter. */
const wantHeld = () => s.paused || s.scrubbing;
/** Bring the audio in line with wantHeld(), in order after earlier taps; each step does what the latest state asks. */
function audioFollow(): Promise<unknown> {
  const gen = playbackGeneration;
  pauseWork = pauseWork.then(async () => {
    const pausing = wantHeld();
    if (gen !== playbackGeneration || !s.line || audioHeld === pausing) return; // superseded, or nothing to change
    audioHeld = pausing;
    if (pausing) {
      const held = await pauseKokoro();
      if (!held && gen === playbackGeneration && wantHeld()) {
        recordDiagnostic("playback.pause_stop", { key: s.now?.key, at: s.line?.at });
        heldByStop = true;
        invalidate?.();
        stopKokoro();
      }
    } else if (lastFix && s.now && !stillNear(s.now, lastFix)) {
      // you walked on while it was paused: don't pick up a story about something far behind
      recordDiagnostic("playback.resume_stale", { key: s.now.key, fix: lastFix });
      stopSpeech();
      set({ now: null, line: null });
      next();
    } else if (heldByStop) {
      heldByStop = false;
      respeak?.();
    } else await resumeKokoro();
  }).catch(() => {});
  return pauseWork;
}

/**
 * The app came back to the screen (or went away). Nothing here unpauses. On return: the voice is checked and repaired
 * if iOS left it dead, and a story about something you've since walked away from is dropped rather than carried on.
 */
export function appStateChanged(state: string) {
  onScreen = state !== "background";
  if (onScreen) notify();
  recordDiagnostic("app.state", { state, key: s.now?.key, paused: s.paused, playing: !!s.line, queue: s.queue.length, fix: lastFix, voice: voiceStatus().state });
  if (state !== "active") return;
  if (s.now && s.line && !s.paused && lastFix && !stillNear(s.now, lastFix)) {
    recordDiagnostic("playback.left_subject", { key: s.now.key, fix: lastFix, on: "return" });
    stopSpeech();
    set({ now: null, line: null });
    next();
    return;
  }
  void checkVoice("returned to the app");
}

/** Start the current story over. */
export function replay() {
  const item = s.now ?? s.last;
  if (!item) return;
  stopSpeech();
  savePause(null);
  play(item, true);
}

export const RATES = [1, 1.25, 1.5] as const;
/** Next speaking speed, from the word being said. */
export function cycleRate() {
  set({ rate: RATES[(RATES.indexOf(s.rate as (typeof RATES)[number]) + 1) % RATES.length] });
  recordDiagnostic("playback.rate", { rate: s.rate });
  setKokoroRate(s.rate); // a playback rate: takes effect on the word being said, nothing is synthesized again
}

export function skip() {
  stopSpeech();
  savePause(null); // you asked for the next one
  set({ now: null, last: null, line: null, paused: false, pos: null });
  next();
}

/** Drop what's playing and everything queued. */
export function clearQueue() {
  stopSpeech();
  savePause(null);
  set({ now: null, last: null, line: null, queue: [], paused: false, pos: null, history: [], histAt: -1, scrubbing: false });
}

// ---------------------------------------------------------------- the reader: seek, hold, history
//
// The reader shows one story at a time and has one timeline: the voice's place in it (pos). Dragging the Sprinter
// holds the audio while he's held and plays from the sentence he's let go on; a cancelled drag lets the audio carry on
// from where it was. Swiping the text goes to the story that played before (or after) this one, from its start.

const clampI = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
const entryOf = (item: Item): HistEntry => item.story && item.tileId
  ? { id: `story:${item.tileId}`, title: guides.get(item.tileId)?.area?.name ?? item.title, tileId: item.tileId }
  : { id: item.key, title: item.title, item };
function itemsOf(e: HistEntry): Item[] {
  if (e.tileId) { const g = guides.get(e.tileId); return g ? storyItems(g) : []; }
  return e.item ? [{ ...e.item, relevance: undefined, route: undefined, routeSteps: undefined }] : [];
}
let navigating: number | null = null; // the history entry a swipe asked for
function noteHistory(item: Item) {
  const e = entryOf(item);
  const asked = navigating; navigating = null;
  if (asked != null && s.history[asked]?.id === e.id) { if (s.histAt !== asked) set({ histAt: asked }); return; }
  if (s.history[s.histAt]?.id === e.id) return; // another part of the story on screen
  const history = [...s.history.filter((h) => h.id !== e.id), e].slice(-HISTORY_MAX);
  set({ history, histAt: history.length - 1 });
}

/** A story as the reader shows it: its parts as they're said (markers removed, the handoff in the words used). */
export type ReaderStory = { id: string; title: string; tileId?: string; parts: string[]; part: number; streaming: boolean; story: boolean };
export function readerStory(item: Item | null = s.now ?? s.last): ReaderStory | null {
  if (!item) return null;
  if (item.story && item.tileId) {
    const g = guides.get(item.tileId);
    const items = g ? storyItems(g) : [item];
    return { id: `story:${item.tileId}`, title: g?.area?.name ?? item.title, tileId: item.tileId, parts: items.map(spokenBody),
      part: partOf(item), streaming: !!g?.draft, story: true };
  }
  return { id: item.key, title: item.title, parts: [spokenBody(item)], part: 0, streaming: false, story: false };
}
/** The story before (-1) or after (+1) the one on screen in what has played, for the swipe's preview. */
export function historyStory(dir: -1 | 1): ReaderStory | null {
  const e = s.history[s.histAt + dir];
  const first = e ? itemsOf(e)[0] : undefined;
  return first ? readerStory(first) : null;
}

/** Play from this sentence of the story on screen (or, `resume` false, stand there paused). Later parts follow it. */
export function seekTo(to: { part: number; sentence: number }, resume = !!s.now && !s.paused) {
  const cur = s.now ?? s.last;
  if (!cur) return;
  const items = cur.story && cur.tileId ? itemsOf(entryOf(cur)) : [{ ...cur, relevance: undefined }];
  if (!items.length) return;
  const i = clampI(to.part, 0, items.length - 1), target = items[i];
  for (const x of items) x.pinned = true;
  const sameStory = (q: Item) => (cur.story ? q.story && q.tileId === cur.tileId : q.key === cur.key);
  const queue = [...items.slice(i + 1), ...s.queue.filter((q) => !sameStory(q))];
  recordDiagnostic("playback.seek", { key: target.key, part: i, sentence: to.sentence, resume });
  stopSpeech();
  set({ queue, scrubbing: false });
  scrubResume = false;
  if (resume) { savePause(null); play(target, true, to.sentence); return; }
  target.startFrom = to.sentence;
  set({ now: target, last: target, line: null, paused: true, pos: { part: i, sentence: to.sentence, frac: 0 } });
  notePause(); // left paused at the new place: a pause like any other, nothing starts it but you
}

/** The story is over and you tap: the whole story again from its start. */
export function replayStory() {
  const cur = s.now ?? s.last;
  if (cur?.story && cur.tileId) seekTo({ part: 0, sentence: 0 }, true);
  else replay();
}

let scrubResume = false;
/** You've picked the Sprinter up (held past a tap, or started dragging): the audio waits, nothing is paused. */
export function scrubBegin() {
  if (s.scrubbing) return;
  scrubResume = !!s.now && !!s.line && !s.paused;
  if (__DEV__) console.log(`[control] hold (audio waits; was ${scrubResume ? "playing" : "not playing"})`);
  set({ scrubbing: true });
  void audioFollow();
}
/** Let go without moving him, or the gesture was cancelled: carry on exactly as before. */
export function scrubCancel() {
  if (!s.scrubbing) return;
  scrubResume = false;
  if (__DEV__) console.log(`[control] let go: carries on ${s.paused ? "paused" : "playing"}`);
  set({ scrubbing: false });
  void audioFollow();
}
/** Let go after dragging him: play from there if it was playing when you picked him up, else stand there. */
export function scrubCommit(to: { part: number; sentence: number }) {
  const resume = s.scrubbing ? scrubResume : !!s.now && !s.paused;
  seekTo(to, resume);
}

/** Go to the story that played before (-1) or after (+1) this one, from its start. False at either end. */
export function goHistory(dir: -1 | 1): boolean {
  const at = s.histAt + dir, e = s.history[at];
  const items = e ? itemsOf(e) : [];
  if (!e || !items.length) return false;
  for (const x of items) x.pinned = true;
  const queue = [...items.slice(1), ...s.queue.filter((q) => !(e.tileId ? q.story && q.tileId === e.tileId : q.key === e.id))];
  recordDiagnostic("playback.history", { from: s.history[s.histAt]?.id, to: e.id, dir });
  stopSpeech();
  savePause(null);
  navigating = at;
  set({ queue, histAt: at, scrubbing: false });
  scrubResume = false;
  play(items[0], true);
  return true;
}

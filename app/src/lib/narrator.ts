import { useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { getArea } from "../../shared/areas";
import { bearing, distanceM, type Fix, type LatLng } from "../../shared/geo";
import { sentences } from "../../shared/speech";
import { cueDirection, leaveDistance, Relevance, type Subject, type Wall } from "../../shared/subject";
import { HANDOFF_PREFIX, type GuidePlace, type Handoff, type RouteStep, type TileGuide } from "../../shared/types";
import { recordDiagnostic } from "./diagnostics";
import {
  cap,
  directionPhrase as formatDirectionPhrase,
  forgetHeading,
  headingNow,
  lookUpPhrase,
  noteCourse,
  openingFor as formatOpeningFor,
  relativeDirection,
  saidName,
} from "./directions";
import {
  BANKED_CUES,
  cueSentence,
  findMentions,
  HANDOFF_PHRASES,
  inlineDirection,
  partSubjects,
  routeSentence,
  splitAt,
  withCues,
  withHandoffPhrase,
  type Mention,
} from "./inline";
import type { LevelState } from "./level";
import { createPauseScope } from "./pauseScope";
import { startPieceSpeaker, type PieceSpeakerHandle, type TranscriptLine } from "./pieceSpeaker";
import type { AudioOutputFactory } from "./audioOutput";
import * as voiceModule from "./voice";
import type { VoiceEngine } from "./voice";

export { forgetHeading, relativeDirection };

// Everything here runs on the phone, no AI and no network:
//  - each block has one narrative, told in parts (TileGuide.story), queued whole once written
//  - directions are computed live just before each place mention is spoken, and walking routes for handoffs are asked on demand
//  - walking away from a part's subjects stops it and drops remaining parts about them (Relevance)
//  - if no story arrives within FALLBACK_MS, a short intro + top notable places are narrated instead
export const SNAP_M = 40;
const TOP_N = 3;
const SNAP_ACC_M = 30; // fixes worse than this (indoors, upstairs) don't snap to anything nearby
const STORY_MIN_CHARS = 120; // an unwritten place needs at least a Wikipedia-length text to be narrated
const NARRATE_MIN_SCORE = 15; // the top 20 of a sparse block is padded with ordinary shops; those get no story
const DROP_FAR_M = 120; // never start a place farther than this
const BEHIND_SKIP_M = 60; // don't start a place that's behind you and farther than this
const KEEP_ON_NEW_BLOCK_M = 70; // entering a new block clears older queued places unless they're this close
const REPEAT_CUE_MS = 12_000;
const DROP_AWAY_M = 30; // drop if you're this much farther than when it was queued
const NAME_REPEAT_MS = 10 * 60 * 1000;
const FALLBACK_MS = 25_000;
const HISTORY_MAX = 30;

type Item = {
  key: string;
  title: string;
  subtitle: string;
  body: string;
  place?: { lat: number; lng: number; name: string; height_m?: number; footprint?: LatLng[] };
  relevance?: Relevance;
  queuedDist?: number;
  startDist?: number;
  tileId?: string;
  story?: boolean;
  route?: Promise<RouteStep[] | null>;
  routeSteps?: RouteStep[] | null;
  pinned?: boolean;
  startFrom?: number;
};

/** Where the voice is in the story on screen: which part, which of its sentences, how far through that sentence. */
export type ReaderPos = { part: number; sentence: number; frac: number };
/** A story that played, for the reader's swipe back and forward. */
export type HistEntry = { id: string; title: string; tileId?: string; item?: Item };

type NState = {
  now: Item | null;
  queue: Item[];
  paused: boolean;
  voiceName: string;
  voiceQuality: string;
  line: TranscriptLine | null;
  rate: number;
  plays: number;
  last: Item | null;
  pos: ReaderPos | null;
  history: HistEntry[];
  histAt: number;
  scrubbing: boolean;
};

const voice: VoiceEngine = {
  get label() { return voiceModule.VOICE_LABEL; },
  status: () => voiceModule.voiceStatus(),
  onStatus: (fn) => voiceModule.onVoiceStatus(fn),
  onLost: (fn) => voiceModule.onVoiceLost(fn),
  load: (createOutput) => voiceModule.loadVoice(createOutput),
  speak: (text, handlers) => voiceModule.speakKokoro(text, handlers),
  stop: () => voiceModule.stopKokoro(),
  pause: () => voiceModule.pauseKokoro(),
  resume: () => voiceModule.resumeKokoro(),
  setRate: (r) => voiceModule.setKokoroRate(r),
  prefetch: (texts) => voiceModule.prefetchSpeech(texts),
  clearBackoff: () => voiceModule.clearSpeechBackoff?.(),
  check: (why) => voiceModule.checkVoice(why),
};

let s: NState = {
  now: null,
  queue: [],
  paused: false,
  voiceName: voice.label,
  voiceQuality: "Kokoro",
  line: null,
  rate: 1,
  last: null,
  plays: 0,
  pos: null,
  history: [],
  histAt: -1,
  scrubbing: false,
};

const subs = new Set<() => void>();
// Word-by-word updates wait while backgrounded; other state updates still go out.
let onScreen = AppState.currentState !== "background";
const notify = () => subs.forEach((f) => f());
const set = (p: Partial<NState>) => {
  s = { ...s, ...p };
  if (onScreen || Object.keys(p).some((k) => k !== "line" && k !== "pos")) notify();
};
const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
/** Subscribe to narrator state (or a narrow primitive/stable slice so consumers don't re-render on every word). */
export function useNarrator(): NState;
export function useNarrator<T>(sel: (state: NState) => T): T;
export function useNarrator<T>(sel?: (state: NState) => T): NState | T {
  return useSyncExternalStore(subscribe, () => (sel ? sel(s) : s));
}

const pauseScope = createPauseScope();
const spoken = new Map<string, number>();
const recentlySpoken = (key: string) => Date.now() - (spoken.get(key) ?? 0) < NAME_REPEAT_MS;
const spokenNames = new Map<string, number>();
const introducedBlocks = new Set<string>();
const guides = new Map<string, TileGuide>();
const queuedParts = new Map<string, number>();
const enteredAt = new Map<string, number>();
const fellBack = new Set<string>();

let playbackGeneration = 0;
let speechWork: Promise<unknown> = Promise.resolve();
let pauseWork: Promise<unknown> = Promise.resolve();
let heldByStop = false;
let audioHeld = false;
let activeSpeaker: PieceSpeakerHandle | null = null;
let lastFix: Fix | null = null;
let lastGuide: TileGuide | undefined;
let level: LevelState = { level: "street", rise: 0 };

type RouteRequester = (from: LatLng, to: LatLng) => Promise<RouteStep[] | null>;
let routeRequester: RouteRequester | null = null;
export function setRouteRequester(fn: RouteRequester | null) { routeRequester = fn; }

export function directionPhrase(you: Fix | LatLng, place: { lat: number; lng: number; name: string }): string {
  return formatDirectionPhrase(you, place, level);
}
export function openingFor(you: Fix, place: { lat: number; lng: number; name: string }): string {
  return formatOpeningFor(you, place, level, lastGuide, narratable);
}

function stopSpeech() {
  recordDiagnostic("playback.stop", { key: s.now?.key, line: s.line, fix: lastFix });
  ++playbackGeneration;
  heldByStop = audioHeld = false;
  activeSpeaker = null;
  voice.stop();
}

let stopVoiceListeners: (() => void) | null = null;

export function initNarrator(createOutput?: AudioOutputFactory): () => void {
  stopVoiceListeners?.();
  pauseScope.load();
  const offStatus = voice.onStatus((v) => {
    if (v.state !== "ready") return;
    set({ voiceName: voice.label, voiceQuality: "Kokoro" });
    if (s.now && !s.line && !s.paused) play(s.now);
    voice.prefetch(BANKED_CUES);
  });
  const offLost = voice.onLost((why) => {
    recordDiagnostic("playback.voice_lost", { key: s.now?.key, why, paused: s.paused, at: s.line?.at });
    if (!s.now || !s.line) return;
    if (s.paused) { heldByStop = true; audioHeld = true; return; }
    activeSpeaker?.respeak();
  });
  const cleanup = () => {
    offStatus();
    offLost();
    if (stopVoiceListeners === cleanup) stopVoiceListeners = null;
  };
  stopVoiceListeners = cleanup;
  void voice.load(createOutput);
  return cleanup;
}

// ---------------------------------------------------------------- helpers

function wallsFor(tileId?: string): Wall[] {
  const g = (tileId && guides.get(tileId)) || lastGuide;
  return [...(g?.walls ?? []), ...(g?.places ?? []).flatMap((p) => (p.footprint ? [p.footprint] : []))];
}
function blockSpots(tileId?: string) {
  const g = (tileId && guides.get(tileId)) || lastGuide;
  return (g?.places ?? []).map((p) => ({ name: p.name, lat: p.lat, lng: p.lng, footprint: p.footprint }));
}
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

let lastHandoff = -1;
const handoffChoice = new Map<string, number>();
function handoffPhrase(item: Item): number {
  let i = handoffChoice.get(item.key);
  if (i == null) {
    do i = Math.floor(Math.random() * HANDOFF_PHRASES.length); while (i === lastHandoff);
    handoffChoice.set(item.key, i);
    lastHandoff = i;
  }
  return i;
}
function spokenBody(item: Item): string {
  return item.story && item.body.includes(HANDOFF_PREFIX)
    ? withHandoffPhrase(item.body, HANDOFF_PREFIX, handoffPhrase(item))
    : item.body;
}
function restOfStory(item: Item): string[] {
  const g = item.tileId ? guides.get(item.tileId) : undefined;
  const parts = g ? storyItems(g) : [];
  const at = parts.findIndex((x) => x.key === item.key);
  return parts.slice(at + 1).flatMap((x) => sentences(spokenBody(x)).map((t) => t.text));
}

const partOf = (item: Item) => (item.story ? Number(item.key.split(":").pop()) || 0 : 0);

function subjectsFor(item: Item): Subject[] {
  if (!item.story || !item.tileId) return item.place ? [item.place] : [];
  const g = guides.get(item.tileId);
  const items = g ? storyItems(g) : [item];
  const i = Math.max(0, items.findIndex((x) => x.key === item.key));
  const parts = items.map((x) => ({ text: x.body, place: x.place }));
  return partSubjects(parts, i, blockSpots(item.tileId), getArea(item.tileId), lastFix);
}
function stillNear(item: Item, fix: LatLng): boolean {
  if (item.pinned) return true;
  const m = new Relevance(subjectsFor(item)).distance(fix);
  return !m || m.d <= leaveDistance(m);
}
function notePause() {
  pauseScope.note({ itemKey: s.now?.key, itemTileId: s.now?.tileId, lastFix, lastGuide, guides });
}

// ---------------------------------------------------------------- playback

function play(item: Item, manual = false, from = item.startFrom ?? 0) {
  if (!manual && pauseScope.get()) {
    recordDiagnostic("playback.held_by_pause", { key: item.key, scope: pauseScope.get() });
    if (s.line) return;
    set({ now: item, line: null, paused: true, pos: { part: partOf(item), sentence: from, frac: 0 } });
    item.startFrom = from || undefined;
    return;
  }
  if (voice.status().state !== "ready") {
    set({ now: item, line: null, paused: false, pos: { part: partOf(item), sentence: from, frac: 0 } });
    item.startFrom = from || undefined;
    void voice.load();
    return;
  }
  item.startFrom = undefined;
  const handoffPiece = !!item.story && item.body.includes(HANDOFF_PREFIX);
  const whole = spokenBody(item), written = sentences(whole);
  const start = Math.max(0, Math.min(from, written.length - 1));
  const body = start > 0 ? whole.slice(written[start].at) : whole;
  const street = level.level === "street" && !!lastFix;
  const mentions: Mention[] = item.story && street ? findMentions(body, blockSpots(item.tileId), { repeats: true }) : [];
  const pieces = splitAt(body, mentions);
  let lead = 0;
  if (!item.story && item.place && lastFix && start === 0) {
    item.startDist = distanceM(lastFix, item.place);
    const opening = `${openingFor(lastFix, item.place)}${lookUpPhrase(lastFix, item.place, level)}`.trim();
    lead = sentences(opening).length;
    pieces[0] = `${opening} ${pieces[0]}`.trim();
  }
  if (manual) voice.clearBackoff();
  if (handoffPiece) askRoute(item);
  voice.prefetch(sentences(pieces.join("")).map((x) => x.text));
  if (item.story) voice.prefetch(restOfStory(item));
  const total = pieces.length + (handoffPiece ? 1 : 0);

  const cues = new Map<string, { direction: string; at: number }>();
  let waiting: { name: string; phrase: string }[] = [];
  const cueTexts = new Set<string>();
  const build = (k: number): string => {
    if (k < pieces.length) {
      const m = mentions[k - 1];
      let phrase = lastFix && level.level === "street" ? inlineDirection(lastFix, m.places, headingNow(), wallsFor(item.tileId)) : "";
      const key = m.name.toLowerCase(), before = cues.get(key);
      if (m.repeat && before && (headingNow() == null || cueDirection(phrase) === before.direction || Date.now() - before.at < REPEAT_CUE_MS)) phrase = "";
      if (phrase) cues.set(key, { direction: cueDirection(phrase), at: Date.now() });
      recordDiagnostic("playback.cue", { key: item.key, name: m.name, repeat: !!m.repeat, phrase, fix: lastFix, heading: headingNow() });
      if (phrase) waiting.push({ name: m.name, phrase });
      const lines = waiting.length === 1 ? [cueSentence(waiting[0].phrase)] : waiting.map((c) => `${cap(saidName(c.name))} is ${c.phrase}.`);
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
  const posAt = (P: number): ReaderPos => {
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
  recordDiagnostic("playback.start", { item, fix: lastFix, level, rate: s.rate, queue: s.queue.map((i) => i.key) });
  set({ now: item, last: item, paused: false, plays: s.plays + 1, pos: { part, sentence: start, frac: 0 } });
  if (__DEV__) console.log(`[narrate] ${item.queuedDist != null ? Math.round(item.queuedDist) + "m→" + Math.round(item.startDist ?? 0) + "m " : ""}${item.subtitle}${mentions.length ? ` · names ${mentions.map((m) => m.name).join(", ")}` : ""}`);

  const generation = ++playbackGeneration;
  speechWork = speechWork.then(() => {
    if (generation !== playbackGeneration || s.paused) return;
    activeSpeaker = startPieceSpeaker({
      voice,
      isCurrent: () => generation === playbackGeneration,
      isPaused: () => s.paused,
      getLine: () => s.line,
      setLine: (line, at) => set(at != null ? { line, pos: posAt(at) } : { line }),
      getRate: () => s.rate,
      getItemKey: () => s.now?.key,
      getLastFix: () => lastFix,
      onVoiceUnavailable: () => { stopSpeech(); set({ line: null }); },
      scheduleWork: (fn) => { speechWork = speechWork.then(fn); },
      first: pieces[0],
      build,
      total,
      cueTexts,
      restAfter: (k) => pieces.slice(k + 1).join(""),
      onFinished: () => { if (generation === playbackGeneration) next(); },
    });
  }).catch(() => { if (generation === playbackGeneration) next(); });
}

// ---------------------------------------------------------------- queue & location updates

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
  if (item.story && item.tileId === lastGuide?.tile_id) return false;
  const d = distanceM(lastFix, item.place);
  if (d > DROP_FAR_M || (item.queuedDist != null && d > item.queuedDist + DROP_AWAY_M)) return true;
  const h = headingNow();
  if (h != null && d > BEHIND_SKIP_M) {
    const rel = (bearing(lastFix, item.place) - h + 360) % 360;
    if (rel >= 130 && rel < 230) return true;
  }
  return false;
}

function next() {
  if (s.paused) return;
  let queue = s.queue;
  let head: Item | undefined;
  while ((head = queue[0]) && tooFar(head)) {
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
  const existing = s.queue.findIndex(
    (queued) => queued.key === item.key || (!item.story && !queued.story && item.place && queued.place?.name.toLowerCase() === item.place.name.toLowerCase()),
  );
  if (existing >= 0) {
    const queue = [...s.queue];
    const old = queue.splice(existing, 1)[0];
    queue.splice(where === "front" ? 0 : existing, 0, { ...item, queuedDist: old.queuedDist });
    set({ queue });
    return;
  }
  if (!s.now) return play(item);
  set({ queue: where === "front" ? [item, ...s.queue] : [...s.queue, item] });
}

const placeItem = (p: GuidePlace): Item => ({
  key: `place:${p.id}`,
  title: p.name,
  subtitle: p.category,
  body: p.narration || p.description,
  place: { lat: p.lat, lng: p.lng, name: p.name, height_m: p.height_m, footprint: p.footprint },
});

function storyItems(guide: TileGuide): Item[] {
  const parts = guide.story ?? [];
  const byId = new Map(guide.places.map((p) => [p.id, p]));
  return parts.map((part, i) => {
    const p = part.place_id ? byId.get(part.place_id) : undefined;
    return {
      key: `story:${guide.tile_id}:${i}`,
      tileId: guide.tile_id,
      story: true,
      body: part.text,
      title: p?.name ?? guide.area?.name ?? "This block",
      subtitle: `Block story · part ${i + 1}`,
      place: p ? { lat: p.lat, lng: p.lng, name: p.name, height_m: p.height_m, footprint: p.footprint } : undefined,
    };
  });
}

const storyStarted = (tileId: string) => queuedParts.has(tileId);
function queueNewParts(guide: TileGuide) {
  const n = queuedParts.get(guide.tile_id) ?? 0;
  const items = storyItems(guide);
  if (items.length <= n) return;
  queuedParts.set(guide.tile_id, items.length);
  const heard = (name: string) => Date.now() - (spokenNames.get(name.toLowerCase()) ?? 0) < NAME_REPEAT_MS;
  for (const item of items.slice(n)) {
    if (fellBack.has(guide.tile_id) && item.place && heard(item.place.name)) continue;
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

  if (pauseScope.checkRelease(fix, guide, guides)) {
    stopSpeech();
    heldByStop = false; audioHeld = false;
    const area = pauseScope.confirmedArea();
    set({ now: null, line: null, paused: false, queue: s.queue.filter((i) => i.tileId === area) });
    next();
  }

  const kept = s.queue.filter((i) => !tooFar(i));
  if (kept.length !== s.queue.length) set({ queue: kept });
  checkRelevance(fix);
  if (!guide) return;

  if (s.now && !s.line && voice.status().state !== "ready" && ((s.now.story && s.now.tileId !== guide.tile_id) || tooFar(s.now))) {
    stopSpeech();
    set({ now: null, line: null, paused: false });
  }

  if (!introducedBlocks.has(guide.tile_id)) {
    introducedBlocks.add(guide.tile_id);
    enteredAt.set(guide.tile_id, Date.now());
    const stay = s.queue.filter((i) => i.pinned || (i.story ? i.tileId === guide.tile_id : i.place ? distanceM(fix, i.place) <= KEEP_ON_NEW_BLOCK_M : i.tileId === guide.tile_id));
    if (stay.length !== s.queue.length) {
      if (__DEV__) console.log(`[narrate] dropped ${s.queue.length - stay.length} queued from previous block`);
      set({ queue: stay });
    }
  }

  const whole = !!guide.story?.length && !guide.draft && !guide.streaming;
  if (whole) {
    if (!storyStarted(guide.tile_id) && fellBack.has(guide.tile_id)) set({ queue: s.queue.filter((i) => i.story || !i.place) });
    queueNewParts(guide);
  } else if (!fellBack.has(guide.tile_id) && ((!guide.draft && !guide.streaming) || Date.now() - (enteredAt.get(guide.tile_id) ?? 0) > FALLBACK_MS)) {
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

  if (storyStarted(guide.tile_id)) return;
  if ((fix.acc != null && fix.acc > SNAP_ACC_M) || level.level !== "street") return;

  const near = guide.places
    .map((p) => ({ p, d: distanceM(fix, p) }))
    .filter((x) => x.d <= SNAP_M)
    .sort((a, b) => b.d - a.d);
  for (const { p } of near) if (narratable(p)) enqueue(placeItem(p), "front");

  const now = s.now, head = s.queue[0];
  const left = now?.place && distanceM(fix, now.place) > SNAP_M
    && ((now.startDist ?? Infinity) <= SNAP_M || distanceM(fix, now.place) >= (now.startDist ?? 0) + 20);
  if (!s.paused && left && now?.place && head?.place && distanceM(fix, head.place) <= SNAP_M) {
    if (__DEV__) console.log(`[narrate] switch ${now.title} → ${head.title}`);
    stopSpeech();
    set({ now: null, line: null, paused: false });
    next();
  }
}

export function setLevel(nextLevel: LevelState) {
  if (__DEV__ && nextLevel.level !== level.level) console.log(`[narrate] level ${nextLevel.level} ${nextLevel.rise.toFixed(1)} m`);
  level = nextLevel;
}

// ---------------------------------------------------------------- controls

export function playPlace(p: GuidePlace) {
  stopSpeech();
  set({ queue: s.queue.filter((i) => i.key !== `place:${p.id}`) });
  pauseScope.save(null);
  play(placeItem(p), true);
}

export function togglePause(): Promise<unknown> {
  recordDiagnostic("playback.pause_toggle", { key: s.now?.key, wasPaused: s.paused, fix: lastFix });
  if (!s.now) { replay(); return Promise.resolve(); }
  if (!s.line) {
    if (voice.status().state === "failed") { void voice.load(); return Promise.resolve(); }
    set({ paused: !s.paused });
    if (s.paused) notePause(); else pauseScope.save(null);
    if (!s.paused && voice.status().state === "ready") play(s.now!, true);
    return Promise.resolve();
  }
  const pausing = !s.paused;
  set({ paused: pausing });
  if (pausing) notePause(); else pauseScope.save(null);
  return audioFollow();
}

const wantHeld = () => s.paused || s.scrubbing;
function audioFollow(): Promise<unknown> {
  const gen = playbackGeneration;
  pauseWork = pauseWork.then(async () => {
    const pausing = wantHeld();
    if (gen !== playbackGeneration || !s.line || audioHeld === pausing) return;
    audioHeld = pausing;
    if (pausing) {
      const held = await voice.pause();
      if (!held && gen === playbackGeneration && wantHeld()) {
        recordDiagnostic("playback.pause_stop", { key: s.now?.key, at: s.line?.at });
        heldByStop = true;
        activeSpeaker?.invalidate();
        voice.stop();
      }
    } else if (lastFix && s.now && !stillNear(s.now, lastFix)) {
      recordDiagnostic("playback.resume_stale", { key: s.now.key, fix: lastFix });
      stopSpeech();
      set({ now: null, line: null });
      next();
    } else if (heldByStop) {
      heldByStop = false;
      activeSpeaker?.respeak();
    } else {
      await voice.resume();
    }
  }).catch(() => {});
  return pauseWork;
}

export function appStateChanged(state: string) {
  onScreen = state !== "background";
  if (onScreen) notify();
  recordDiagnostic("app.state", { state, key: s.now?.key, paused: s.paused, playing: !!s.line, queue: s.queue.length, fix: lastFix, voice: voice.status().state });
  if (state !== "active") return;
  if (s.now && s.line && !s.paused && lastFix && !stillNear(s.now, lastFix)) {
    recordDiagnostic("playback.left_subject", { key: s.now.key, fix: lastFix, on: "return" });
    stopSpeech();
    set({ now: null, line: null });
    next();
    return;
  }
  void voice.check("returned to the app");
}

export function replay() {
  const item = s.now ?? s.last;
  if (!item) return;
  stopSpeech();
  pauseScope.save(null);
  play(item, true);
}

export const RATES = [1, 1.25, 1.5] as const;
export function cycleRate() {
  set({ rate: RATES[(RATES.indexOf(s.rate as (typeof RATES)[number]) + 1) % RATES.length] });
  recordDiagnostic("playback.rate", { rate: s.rate });
  voice.setRate(s.rate);
}

export function skip() {
  stopSpeech();
  pauseScope.save(null);
  set({ now: null, last: null, line: null, paused: false, pos: null });
  next();
}

export function clearQueue() {
  stopSpeech();
  pauseScope.save(null);
  set({ now: null, last: null, line: null, queue: [], paused: false, pos: null, history: [], histAt: -1, scrubbing: false });
}

// ---------------------------------------------------------------- reader: seek, hold, history

const clampI = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
const entryOf = (item: Item): HistEntry => item.story && item.tileId
  ? { id: `story:${item.tileId}`, title: guides.get(item.tileId)?.area?.name ?? item.title, tileId: item.tileId }
  : { id: item.key, title: item.title, item };
function itemsOf(e: HistEntry): Item[] {
  if (e.tileId) { const g = guides.get(e.tileId); return g ? storyItems(g) : []; }
  return e.item ? [{ ...e.item, relevance: undefined, route: undefined, routeSteps: undefined }] : [];
}

let navigating: number | null = null;
function noteHistory(item: Item) {
  const e = entryOf(item);
  const asked = navigating; navigating = null;
  if (asked != null && s.history[asked]?.id === e.id) { if (s.histAt !== asked) set({ histAt: asked }); return; }
  if (s.history[s.histAt]?.id === e.id) return;
  const history = [...s.history.filter((h) => h.id !== e.id), e].slice(-HISTORY_MAX);
  set({ history, histAt: history.length - 1 });
}

/** A story as the reader shows it: its parts as they're said (handoff in the words used). */
export type ReaderStory = { id: string; title: string; tileId?: string; parts: string[]; part: number; streaming: boolean; story: boolean };
export function readerStory(item: Item | null = s.now ?? s.last, guide?: TileGuide): ReaderStory | null {
  if (!item) return null;
  if (item.story && item.tileId) {
    const g = guide ?? guides.get(item.tileId);
    const items = g ? storyItems(g) : [item];
    return {
      id: `story:${item.tileId}`,
      title: g?.area?.name ?? item.title,
      tileId: item.tileId,
      parts: items.map(spokenBody),
      part: partOf(item),
      streaming: !!g?.draft,
      story: true,
    };
  }
  return { id: item.key, title: item.title, parts: [spokenBody(item)], part: 0, streaming: false, story: false };
}

export function historyStory(dir: -1 | 1): ReaderStory | null {
  const e = s.history[s.histAt + dir];
  const first = e ? itemsOf(e)[0] : undefined;
  return first ? readerStory(first) : null;
}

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
  if (resume) { pauseScope.save(null); play(target, true, to.sentence); return; }
  target.startFrom = to.sentence;
  set({ now: target, last: target, line: null, paused: true, pos: { part: i, sentence: to.sentence, frac: 0 } });
  notePause();
}

export function replayStory() {
  const cur = s.now ?? s.last;
  if (cur?.story && cur.tileId) seekTo({ part: 0, sentence: 0 }, true);
  else replay();
}

let scrubResume = false;
export function scrubBegin() {
  if (s.scrubbing) return;
  // Finished stories aren't paused: dragging back from the end plays from where you drop Lantern.
  scrubResume = !s.paused && ((!!s.now && !!s.line) || (!s.now && !!s.last));
  if (__DEV__) console.log(`[control] hold (audio waits; was ${scrubResume ? "playing" : "not playing"})`);
  set({ scrubbing: true });
  void audioFollow();
}
export function scrubCancel() {
  if (!s.scrubbing) return;
  scrubResume = false;
  if (__DEV__) console.log(`[control] let go: carries on ${s.paused ? "paused" : "playing"}`);
  set({ scrubbing: false });
  void audioFollow();
}
export function scrubCommit(to: { part: number; sentence: number }) {
  const resume = s.scrubbing ? scrubResume : !s.paused && (!!s.now || !!s.last);
  seekTo(to, resume);
}

export function goHistory(dir: -1 | 1): boolean {
  const at = s.histAt + dir, e = s.history[at];
  const items = e ? itemsOf(e) : [];
  if (!e || !items.length) return false;
  for (const x of items) x.pinned = true;
  const queue = [...items.slice(1), ...s.queue.filter((q) => !(e.tileId ? q.story && q.tileId === e.tileId : q.key === e.id))];
  recordDiagnostic("playback.history", { from: s.history[s.histAt]?.id, to: e.id, dir });
  stopSpeech();
  pauseScope.save(null);
  navigating = at;
  set({ queue, histAt: at, scrubbing: false });
  scrubResume = false;
  play(items[0], true);
  return true;
}

import { recordDiagnostic } from "./diagnostics";
import Constants, { ExecutionEnvironment } from "expo-constants";
import { useSyncExternalStore } from "react";
import type { AudioBuffer, AudioBufferSourceNode, AudioContext } from "react-native-audio-api";
import type { KokoroTextToSpeech } from "react-native-executorch";

/**
 * The narrator's voice: Kokoro, run on the phone, American English. Text is synthesized in chunks; each chunk is
 * scheduled straight after the audio already queued, so pieces play back to back without a gap. Words are reported
 * as the audio reaches them (for the transcript and for building the next piece in time).
 *
 * Speed is a playback setting, not a synthesis one: Kokoro always speaks at 1×, and the audio API's pitch-preserving
 * time stretch (WSOLA, `pitchCorrection`) plays it faster. Kokoro's own speed input is not linear (asked for 1.25 it
 * speaks about 1.17× faster) and changing it meant synthesizing again, a stall of a second or more; a playback rate
 * changes at once, on audio already made, and lands within 1% of the speed asked for.
 *
 * XNNPACK runs on the CPU, so it keeps working with the phone locked in a pocket; iOS doesn't let a backgrounded app
 * use the GPU, which the Core ML build may.
 *
 * The native libraries are loaded on demand. Expo Go cannot narrate because it has no Kokoro runtime.
 */
const VOICE = "af_heart"; // American, the best-rated Kokoro voice
export const VOICE_LABEL = "Kokoro · Heart (American)";

export type VoiceStatus = { state: "off" | "downloading" | "loading" | "ready" | "failed"; progress: number; error?: string };
let status: VoiceStatus = { state: "off", progress: 0 };
const watchers = new Set<(s: VoiceStatus) => void>();
const setStatus = (s: VoiceStatus) => {
  if (s.state !== status.state) recordDiagnostic("voice.status", s);
  status = s;
  watchers.forEach((f) => f(s));
};
export const voiceStatus = () => status;
export function onVoiceStatus(f: (s: VoiceStatus) => void) { watchers.add(f); return () => { watchers.delete(f); }; }
export const useVoiceStatus = () => useSyncExternalStore(onVoiceStatus, voiceStatus);

let tts: KokoroTextToSpeech<string> | null = null;
let ctx: AudioContext | null = null;
let manager: { setAudioSessionActivity?: (on: boolean) => Promise<void> } | null = null;
let makeContext: (() => AudioContext) | null = null; // to rebuild the context when iOS leaves it dead

/** Download (first launch only; cached after) and load the model. `silent`: synthesize without any audio output. */
export async function loadVoice(silent: boolean) {
  if (status.state !== "off" && status.state !== "failed") return;
  muted = silent;
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) { // Expo Go: no native Kokoro
    setStatus({ state: "failed", progress: 0, error: "Kokoro needs a development or TestFlight build." });
    return;
  }
  const t0 = Date.now();
  try {
    /* eslint-disable @typescript-eslint/no-require-imports -- native modules, absent in Expo Go */
    const et: typeof import("react-native-executorch") = require("react-native-executorch");
    const audio: typeof import("react-native-audio-api") = require("react-native-audio-api");
    /* eslint-enable @typescript-eslint/no-require-imports */
    const { createKokoroTextToSpeech, download, models, setTelemetryEnabled } = et;
    const { AudioContext, AudioManager } = audio;
    manager = AudioManager;
    const MODEL = models.textToSpeech.KOKORO.EN_US.XNNPACK_FP32;
    setTelemetryEnabled(false);
    setStatus({ state: "downloading", progress: 0 });
    const local = await download(MODEL, { onProgress: (p) => setStatus({ state: "downloading", progress: p }) });
    setStatus({ state: "loading", progress: 1 });
    tts = (await createKokoroTextToSpeech(local)) as KokoroTextToSpeech<string>;
    if (!muted) {
      AudioManager.setSystemOptions({ ios: { category: "playback", mode: "spokenAudio", options: ["duckOthers"] } });
      makeContext = () => new AudioContext({ sampleRate: 24000 });
      ctx = makeContext();
      // Making the context starts the engine, which activates the audio session ("duck others"): other apps were held
      // quieter from launch on, story or not. It's let go until there's something to say.
      sessionOn = true;
      setAudible(false, "loaded");
      // calls, Siri, other apps' audio: logged, and checked when they end (the engine may not come back by itself)
      try {
        AudioManager.observeAudioInterruptions(true);
        AudioManager.addSystemEventListener("interruption", (e) => {
          recordDiagnostic("voice.interruption", { ...e, state: ctx?.state, wantPaused });
          if (e.type === "ended") void checkVoice("interruption ended");
        });
        AudioManager.addSystemEventListener("routeChange", (e) => recordDiagnostic("voice.route", { ...e, state: ctx?.state }));
      } catch { /* events are diagnostics only */ }
    }
    setStatus({ state: "ready", progress: 1 });
    if (__DEV__) console.log(`[voice] Kokoro ready in ${((Date.now() - t0) / 1000).toFixed(1)}s${muted ? " (silent)" : ""}`);
  } catch (e) {
    tts = null;
    setStatus({ state: "failed", progress: 0, error: String(e).slice(0, 300) });
    if (__DEV__) console.log(`[voice] Kokoro unavailable: ${String(e).slice(0, 120)}`);
  }
}

// ---------------------------------------------------------------- the audio session: held only while narrating
//
// iOS lowers other apps' audio for as long as our session is active, whether or not anything plays: suspending the
// context only stops the engine, it doesn't give the session back. So the session is activated when speech is queued
// and deactivated (telling the others to come back up) when paused, and shortly after the last audio has played, so
// consecutive sentences don't pump the other audio up and down.
const IDLE_RELEASE_MS = 1200;
let wantAudio = false; // speech is queued or playing
let sessionOn = false;
let sessionWork: Promise<void> = Promise.resolve();
let idleTimer: ReturnType<typeof setTimeout> | null = null;
function setAudible(on: boolean, why: string) {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null; }
  wantAudio = on;
  sessionWork = sessionWork.then(() => applySession(why)).catch((e) => recordDiagnostic("voice.session_failed", { why, error: String(e).slice(0, 200) }));
  return sessionWork;
}
async function applySession(why: string) {
  if (!ctx) return;
  const on = wantAudio && !wantPaused;
  if (on) {
    if (!sessionOn) { await manager?.setAudioSessionActivity?.(true); sessionOn = true; recordDiagnostic("voice.session", { active: true, why }); }
    if (ctx.state === "suspended") await ctx.resume();
  } else {
    if (ctx.state === "running") await ctx.suspend();
    if (sessionOn) { await manager?.setAudioSessionActivity?.(false); sessionOn = false; recordDiagnostic("voice.session", { active: false, why }); }
  }
}
/** Nothing left to say: give the session back after a moment, unless more speech comes. */
function releaseSoon(why: string) {
  if (idleTimer || !wantAudio) return;
  idleTimer = setTimeout(() => { idleTimer = null; if (!speaking) void setAudible(false, why); }, IDLE_RELEASE_MS);
}
/** Test seam: whether the audio session is held (other apps ducked). */
export const audioSessionHeld = () => sessionOn;

// ---------------------------------------------------------------- the timeline

// Silent mode keeps its own clock (sped up), so the simulator runs the real synthesis and timing with no sound.
let muted = false;
const SILENT_SPEEDUP = 4;
let virtualBase = 0, virtualAt = 0, virtualPaused = false;
function clock(): number {
  if (ctx) return ctx.currentTime;
  return virtualPaused ? virtualAt : virtualAt + ((Date.now() - virtualBase) / 1000) * SILENT_SPEEDUP;
}

let generation = 0;
let work: Promise<unknown> = Promise.resolve(); // one synthesis at a time

// The timeline runs in "content" seconds: seconds of 1× speech. The clock maps to it through the playback rate, so a
// speed change moves nothing that's queued: it only changes how fast content time passes from now on.
let rate = 1;
let anchorClock = 0, anchorContent = 0;
const contentAt = (clk: number) => anchorContent + (clk - anchorClock) * rate;
const clockAt = (c: number) => anchorClock + (c - anchorContent) / rate;
let endContent = 0; // where the queued audio ends, in content seconds
type Segment = { buffer: AudioBuffer; c0: number; d: number; src: AudioBufferSourceNode | null };
let segments: Segment[] = [];
let cues: { c: number; run: () => void }[] = [];
let ticker: ReturnType<typeof setInterval> | null = null;
/** Starts the clock and content time together again (after a stop, or on a fresh context whose clock is back at 0). */
function reanchor() { anchorClock = clock(); anchorContent = 0; endContent = 0; }

function playSegment(seg: Segment, from: number) {
  if (!ctx) return;
  const src = ctx.createBufferSource({ pitchCorrection: true });
  src.buffer = seg.buffer;
  src.playbackRate.value = rate;
  src.connect(ctx.destination);
  const offset = Math.max(0, from - seg.c0);
  src.start(Math.max(clockAt(Math.max(seg.c0, from)), 0), offset);
  seg.src = src;
  src.onended = () => { if (seg.src === src) segments = segments.filter((x) => x !== seg); };
}

function cue(c: number, run: () => void) {
  cues.push({ c, run });
  startTicker();
}
/** Polls the audio clock for due word reports: only while there are some and the audio isn't paused. */
function startTicker() {
  if (wantPaused || !cues.length) return;
  ticker ??= setInterval(() => {
    const clk = clock();
    watchClock(clk);
    const now = contentAt(clk);
    const due = cues.filter((x) => x.c <= now);
    if (!due.length) return;
    cues = cues.filter((x) => x.c > now);
    due.sort((a, b) => a.c - b.c).forEach((x) => x.run());
    if (!cues.length && ticker) { clearInterval(ticker); ticker = null; }
  }, 40);
}

/**
 * Plays everything from now on at `r`× (pitch kept). Immediate: the sound playing now changes speed where it is, the
 * audio queued behind it is rescheduled, and word reports follow the new speed. Nothing is synthesized again.
 */
export function setKokoroRate(r: number) {
  if (!(r > 0) || r === rate) return;
  const clk = clock(), now = contentAt(clk);
  anchorClock = clk; anchorContent = now; rate = r;
  for (const seg of segments) {
    if (seg.c0 + seg.d <= now) continue;
    if (seg.src && seg.c0 <= now) { try { seg.src.playbackRate.value = r; } catch { /* rebuilt below */ } continue; } // playing
    if (seg.src) { const old = seg.src; seg.src = null; try { old.stop(); } catch { /* not started */ } }
    playSegment(seg, now); // not started yet: moved to where it now falls
  }
  recordDiagnostic("voice.rate", { rate: r, content: now, queued: Math.max(0, endContent - now) });
}

/**
 * Queue `text` behind whatever is playing. `onWord` gets each word's character offset as it's reached; `onDone` fires
 * when its audio has finished (or synthesis failed). Returns false if the voice isn't ready.
 */
export function speakKokoro(text: string, o: { onWord: (at: number) => void; onDone: () => void; clip?: boolean }): boolean {
  if (!tts || status.state !== "ready") return false;
  const gen = generation;
  const model = tts;
  speaking++;
  if (!wantAudio || idleTimer || !sessionOn) void setAudible(true, "speech");
  work = work.then(async () => {
    if (gen !== generation) return;
    const t0 = Date.now();
    let spoken = 0; // seconds of this text already synthesized: word times count from its first chunk
    const banked = clips.get(text);
    if (banked) {
      // A direction clip made earlier by this same voice: Kokoro trims every chunk to its speech and ends it with
      // the same fixed pause, so it joins the narration exactly like the next sentence would have.
      for (const chunk of banked) {
        const c0 = Math.max(contentAt(clock() + 0.03), endContent);
        if (ctx) {
          const buffer = ctx.createBuffer(1, chunk.audio.length, chunk.sampleRate);
          buffer.copyToChannel(chunk.audio as Float32Array<ArrayBuffer>, 0);
          const seg: Segment = { buffer, c0, d: chunk.duration, src: null };
          segments.push(seg);
          playSegment(seg, c0);
        }
        for (const w of chunk.words) cue(c0 + w.start - spoken, () => { if (gen === generation) o.onWord(w.offset); });
        spoken += chunk.duration;
        endContent = c0 + chunk.duration;
      }
      recordDiagnostic("voice.clip", { text, seconds: spoken });
      cue(endContent, () => { spoke(gen); if (gen === generation) o.onDone(); });
      return;
    }
    const keep: Chunk[] = [];
    synthAlive();
    // Kokoro keeps one "synthesizing" flag. After a repair abandoned a stuck synthesis, that one can still finish
    // later and clear the flag under the next synthesis, which then stops early without an error: the rest of the
    // text is never spoken. So the words reached are checked, and anything left is synthesized again.
    const lastWord = lastWordOffset(text);
    let from = 0, reached = -1, tries = 0, complete = false;
    while (from <= lastWord && tries++ < 3) {
    complete = false;
    const base = from;
    for await (const chunk of model.synthesize(text.slice(base), { voice: VOICE, speed: 1 })) {
      synthAlive();
      if (gen !== generation) return;
      complete = !chunk.totalChunks || chunk.chunkIndex + 1 >= chunk.totalChunks; // the generator says how many it planned
      if (o.clip && base === 0) keep.push({ audio: chunk.audio as Float32Array, sampleRate: chunk.sampleRate, duration: chunk.duration, words: chunk.words.map((w) => ({ offset: w.offset, start: w.start })) });
      const c0 = Math.max(contentAt(clock() + 0.03), endContent);
      if (ctx) {
        const buffer = ctx.createBuffer(1, chunk.audio.length, chunk.sampleRate);
        buffer.copyToChannel(chunk.audio as Float32Array<ArrayBuffer>, 0);
        const seg: Segment = { buffer, c0, d: chunk.duration, src: null };
        segments.push(seg);
        playSegment(seg, c0);
      }
      for (const w of chunk.words) {
        const at = base + w.offset;
        reached = Math.max(reached, at);
        cue(c0 + w.start - spoken, () => { if (gen === generation) o.onWord(at); });
      }
      if (__DEV__ && chunk.chunkIndex === 0) console.log(`[voice] first audio after ${Date.now() - t0} ms`);
      spoken += chunk.duration;
      endContent = c0 + chunk.duration;
    }
    if (gen !== generation || complete || reached >= lastWord) break;
    from = nextWordAfter(text, reached);
    if (from > lastWord || !text.slice(from).trim()) break;
    recordDiagnostic("voice.synthesis_cut", { reached, length: text.length });
    spoken = 0; // word times of the rest count from its own first chunk
    }
    synthDone();
    if (o.clip && complete && from === 0 && keep.length) clips.set(text, keep); // said in full in one go: kept for next time
    if (__DEV__) console.log(`[voice] ${spoken.toFixed(1)}s of speech in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    cue(endContent, () => { spoke(gen); if (gen === generation) o.onDone(); });
  }).catch((e) => {
    synthDone();
    spoke(gen);
    recordDiagnostic("voice.synthesis_failed", { error: String(e).slice(0, 200) });
    if (__DEV__) console.warn("[voice] synthesis failed", e);
    if (gen === generation) o.onDone();
  });
  return true;
}

// ---------------------------------------------------------------- direction clips
//
// Each direction cue is its own short sentence ("That's behind you, to the left."), said by Kokoro on this phone. The
// common ones are made ahead, while nothing else is being said, and kept in memory; a cue that isn't banked yet (a
// distance, or a building in between) is made on the spot from the direction worked out just then, and kept too.
// A clip is never used for a different cue: it's looked up by its exact words.
type Chunk = { audio: Float32Array; sampleRate: number; duration: number; words: { offset: number; start: number }[] };
const clips = new Map<string, Chunk[]>();
let speaking = 0; // speech queued or playing: banking waits for it
/** One speech has been heard to its end (or failed). A stop or repair already set the count back to 0. */
function spoke(gen: number) {
  if (gen !== generation) return;
  speaking = Math.max(0, speaking - 1);
  if (!speaking) releaseSoon("finished");
}
let banking: string[] = [];
let bankTimer: ReturnType<typeof setTimeout> | null = null;

/** Make these cue sentences ahead, one at a time, only while the voice has nothing to say. */
export function bankClips(texts: string[]) {
  banking = [...new Set([...banking, ...texts])].filter((t) => !clips.has(t));
  scheduleBank(0);
}
function scheduleBank(ms: number) {
  if (bankTimer || !banking.length) return;
  bankTimer = setTimeout(() => { bankTimer = null; void bankOne(); }, ms);
}
async function bankOne() {
  const model = tts;
  if (!model || status.state !== "ready") return scheduleBank(5000);
  if (speaking || wantPaused) return scheduleBank(2000); // never ahead of narration, never through a pause
  const text = banking.shift();
  if (!text || clips.has(text)) return scheduleBank(0);
  const gen = generation;
  const t0 = Date.now();
  work = work.then(async () => {
    if (gen !== generation || speaking) { banking.unshift(text); return; } // narration came first: try later
    const keep: Chunk[] = [];
    let planned = 0;
    synthAlive();
    for await (const chunk of model.synthesize(text, { voice: VOICE, speed: 1 })) {
      synthAlive();
      planned = chunk.totalChunks ?? chunk.chunkIndex + 1;
      keep.push({ audio: chunk.audio as Float32Array, sampleRate: chunk.sampleRate, duration: chunk.duration, words: chunk.words.map((w) => ({ offset: w.offset, start: w.start })) });
    }
    synthDone();
    if (keep.length >= planned && keep.length) {
      clips.set(text, keep);
      recordDiagnostic("voice.clip_banked", { text, seconds: keep.reduce((n, c) => n + c.duration, 0), ms: Date.now() - t0 });
    }
  }).catch((e) => { synthDone(); recordDiagnostic("voice.clip_failed", { text, error: String(e).slice(0, 200) }); });
  await work;
  scheduleBank(200);
}
/** Test seam: the cue sentences banked so far. */
export const bankedClips = () => [...clips.keys()];

function lastWordOffset(text: string) { let at = -1; for (const m of text.matchAll(/\S+/g)) at = m.index!; return at; }
/** Where the word after the one at `at` starts (0 when nothing was reached). */
function nextWordAfter(text: string, at: number) {
  if (at < 0) return 0;
  const m = /\s+\S/.exec(text.slice(at));
  return m ? at + m.index + m[0].length - 1 : text.length;
}

/** Test seam: whether the word-report timer is running. */
export const voiceTimerRunning = () => ticker !== null;

/** Stop speaking and drop everything queued. A pause is over too: the next speech must not start on a held clock. */
export function stopKokoro() {
  generation++;
  speaking = 0;
  wantPaused = false;
  stopTicker();
  synthDone();
  tts?.synthesizeStop();
  segments.forEach((x) => { try { x.src?.stop(); } catch { /* already ended */ } });
  segments = [];
  cues = [];
  releaseSoon("stopped"); // the session goes back unless the next speech follows straight away
  if (virtualPaused) { virtualBase = Date.now(); virtualPaused = false; }
  reanchor();
}

/**
 * Holds the audio where it is. Resolves true when the audio clock is really held (so nothing more is heard and no word
 * or end callbacks fire); false when the context didn't suspend, and the caller must stop the speech instead.
 */
function stopTicker() { if (ticker) clearInterval(ticker); ticker = null; }

export async function pauseKokoro(): Promise<boolean> {
  wantPaused = true;
  stopTicker(); // a held clock reports nothing: no polling 25 times a second through a pause
  if (ctx) {
    try { await ctx.suspend(); } catch { return false; }
    const held = ctx.state === "suspended";
    if (held) void setAudible(wantAudio, "paused"); // paused: the other apps' audio comes back up
    return held;
  }
  if (!virtualPaused) { virtualAt = clock(); virtualPaused = true; }
  return true;
}

export async function resumeKokoro() {
  wantPaused = false;
  lastMoveAt = Date.now();
  startTicker();
  if (ctx) {
    await setAudible(wantAudio, "resumed"); // takes the session again (if there's speech) and resumes the clock
    if (wantAudio && (ctx.state as string) !== "running") recordDiagnostic("voice.resume_failed", { state: ctx.state });
  }
  else if (virtualPaused) { virtualBase = Date.now(); virtualPaused = false; }
  void checkVoice("resume");
}

// ---------------------------------------------------------------- health: a voice that went dead comes back
//
// After the app has been in the background, a call, or another app's audio, iOS can leave the audio engine stopped
// while the context still looks usable: the clock stops, so no word or end report ever comes and the player is stuck
// until the app is killed. A synthesis that never returns would block every later one the same way. Both are noticed
// here and repaired: the context is resumed, or rebuilt, and the narrator is told to say the current sentence again.

let wantPaused = false; // the listener asked for a pause: a held clock is expected
let lastClockAt = -1, lastMoveAt = Date.now();
const CLOCK_STALL_MS = 4000; // audio due but the clock hasn't moved for this long
const SYNTH_STALL_MS = 25_000; // no new chunk from a running synthesis for this long
let synthTimer: ReturnType<typeof setTimeout> | null = null;
let repairing: Promise<void> | null = null;
const lostWatchers = new Set<(why: string) => void>();
/** Called after the voice was repaired: whatever was being said was dropped and should be said again. */
export function onVoiceLost(f: (why: string) => void) { lostWatchers.add(f); return () => { lostWatchers.delete(f); }; }

function synthAlive() {
  if (synthTimer) clearTimeout(synthTimer);
  synthTimer = setTimeout(() => { synthTimer = null; void repair("synthesis stalled"); }, SYNTH_STALL_MS);
}
function synthDone() { if (synthTimer) clearTimeout(synthTimer); synthTimer = null; }

function watchClock(now: number) {
  if (now !== lastClockAt) { lastClockAt = now; lastMoveAt = Date.now(); return; }
  if (!wantPaused && endContent > contentAt(now) && Date.now() - lastMoveAt > CLOCK_STALL_MS) void repair("audio clock stalled");
}

/**
 * Checks the voice can play (on return to the app, after an interruption, on a play tap) and repairs it if not. Never
 * unpauses: a context the listener paused stays paused.
 */
export async function checkVoice(why: string): Promise<void> {
  if (repairing) return repairing;
  if (!ctx || wantPaused || !wantAudio) return; // idle: the context is let go on purpose
  recordDiagnostic("voice.check", { why, state: ctx.state, clock: ctx.currentTime, endContent, queued: cues.length });
  if (ctx.state === "closed") return repair(`${why}: context closed`);
  if (ctx.state === "suspended") {
    await ctx.resume().catch(() => {});
    if ((ctx.state as string) !== "running") return repair(`${why}: context would not resume`);
  }
  if (endContent > contentAt(clock())) {
    // audio is due: give the clock a moment to move
    const before = clock();
    await new Promise((r) => setTimeout(r, 600));
    if (!wantPaused && clock() === before && endContent > contentAt(before)) return repair(`${why}: clock not moving`);
  }
}

function repair(why: string): Promise<void> {
  repairing ??= (async () => {
    recordDiagnostic("voice.repair", { why, state: ctx?.state, wantPaused });
    if (__DEV__) console.warn(`[voice] repairing: ${why}`);
    generation++;
    speaking = 0;
    synthDone();
    try { tts?.synthesizeStop(); } catch { /* not synthesizing */ }
    segments.forEach((x) => { try { x.src?.stop(); } catch { /* already ended */ } });
    segments = []; cues = [];
    work = Promise.resolve(); // a synthesis that never returned must not block the next one
    if (ctx && makeContext) {
      // always a fresh context: a dead engine can still report "running", so its state can't be trusted
      const old = ctx;
      try { await old.close(); } catch { /* already gone */ }
      try { ctx = makeContext(); sessionOn = true; } catch (e) { recordDiagnostic("voice.repair_failed", { error: String(e).slice(0, 200) }); }
      await applySession("repaired").catch(() => {}); // paused or idle: suspended and the session let go again
    }
    reanchor(); // a fresh context's clock starts again at 0
    lastMoveAt = Date.now(); lastClockAt = -1;
    recordDiagnostic("voice.repaired", { why, state: ctx?.state });
    lostWatchers.forEach((f) => f(why));
  })().finally(() => { repairing = null; });
  return repairing;
}

virtualBase = Date.now();


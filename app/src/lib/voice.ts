import { recordDiagnostic } from "./diagnostics";
import Constants, { ExecutionEnvironment } from "expo-constants";
import { useSyncExternalStore } from "react";
import type { AudioBuffer, AudioBufferSourceNode, AudioContext } from "react-native-audio-api";
import type { KokoroTextToSpeech } from "react-native-executorch";
import { sentences, SPEECH_BATCH, SPEECH_MAX_CHARS, SPEECH_SAMPLE_RATE, SPEECH_VOICE, type Speech } from "../../shared/speech";
import { HTTP_BASE } from "./serverUrl";

/**
 * The narrator's voice: Kokoro, American English, rendered on the Mac (server/src/speech.ts) and sent as MP3 with the
 * time each word starts. Each sentence is scheduled straight after the audio already queued, so they play back to back
 * without a gap, and words are reported as the audio reaches them (for the transcript and for building the next piece
 * in time). The sentences of a story part are asked for together when it starts, so they're here before they're needed.
 *
 * The phone's own Kokoro is the fallback, for a sentence the Mac can't send in time (offline, server down): it's
 * loaded only then. Running it took about 1.3 CPU cores for as long as the narration lasted; playing MP3 takes a sliver.
 *
 * Speed is a playback setting, not a synthesis one: the audio is always made at 1×, and the audio API's
 * pitch-preserving time stretch (WSOLA, `pitchCorrection`) plays it faster. A playback rate changes at once, on audio
 * already made, and lands within 1% of the speed asked for.
 *
 * The native libraries are loaded on demand. Expo Go cannot narrate because it has no native audio engine.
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

let tts: KokoroTextToSpeech<string> | null = null; // the phone's own Kokoro, once it was needed
let audioLib: typeof import("react-native-audio-api") | null = null;
let ctx: AudioContext | null = null;
let manager: { setAudioSessionActivity?: (on: boolean) => Promise<void> } | null = null;
let makeContext: (() => AudioContext) | null = null; // to rebuild the context when iOS leaves it dead

/** Get the audio output ready. `silent`: no audio output at all (the timeline still runs, on its own clock). */
export async function loadVoice(silent: boolean) {
  if (status.state !== "off" && status.state !== "failed") return;
  muted = silent;
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) { // Expo Go: no native audio engine
    setStatus({ state: "failed", progress: 0, error: "Narration needs a development or TestFlight build." });
    return;
  }
  setStatus({ state: "loading", progress: 1 });
  try {
    /* eslint-disable-next-line @typescript-eslint/no-require-imports -- native module, absent in Expo Go */
    const audio: typeof import("react-native-audio-api") = require("react-native-audio-api");
    audioLib = audio;
    const { AudioContext, AudioManager } = audio;
    manager = AudioManager;
    if (!muted) {
      AudioManager.setSystemOptions({ ios: { category: "playback", mode: "spokenAudio", options: ["duckOthers"] } });
      makeContext = () => new AudioContext({ sampleRate: SPEECH_SAMPLE_RATE });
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
    if (__DEV__) console.log(`[voice] ready${muted ? " (silent)" : ""}`);
  } catch (e) {
    setStatus({ state: "failed", progress: 0, error: String(e).slice(0, 300) });
    if (__DEV__) console.log(`[voice] unavailable: ${String(e).slice(0, 120)}`);
  }
}

/** The phone's own Kokoro, downloaded (first time only) and loaded the first time a sentence needs it. */
let onDevice: Promise<KokoroTextToSpeech<string> | null> | null = null;
let onDeviceFailedAt = 0;
const ON_DEVICE_RETRY_MS = 60_000;
function onDeviceVoice(): Promise<KokoroTextToSpeech<string> | null> {
  if (onDevice) return onDevice;
  if (Date.now() - onDeviceFailedAt < ON_DEVICE_RETRY_MS) return Promise.resolve(null);
  onDevice = (async () => {
    try {
      /* eslint-disable-next-line @typescript-eslint/no-require-imports -- native module, absent in Expo Go */
      const et: typeof import("react-native-executorch") = require("react-native-executorch");
      et.setTelemetryEnabled(false);
      const local = await et.download(et.models.textToSpeech.KOKORO.EN_US.XNNPACK_FP32);
      tts = (await et.createKokoroTextToSpeech(local)) as KokoroTextToSpeech<string>;
      if (__DEV__) console.log("[voice] the phone's own Kokoro is loaded (the Mac couldn't be reached)");
      return tts;
    } catch (e) {
      onDevice = null;
      onDeviceFailedAt = Date.now();
      recordDiagnostic("voice.on_device_failed", { error: String(e).slice(0, 200) });
      return null;
    }
  })();
  return onDevice;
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
 * Queue `text` behind whatever is playing, a sentence at a time. `onWord` gets each word's character offset as it's
 * reached; `onDone` fires when its audio has finished (or couldn't be made). Returns false if the voice isn't ready.
 */
export function speakKokoro(text: string, o: { onWord: (at: number) => void; onDone: () => void }): boolean {
  if (status.state !== "ready") return false;
  const gen = generation;
  speaking++;
  if (!wantAudio || idleTimer || !sessionOn) void setAudible(true, "speech");
  const parts = sentences(text);
  prefetchSpeech(parts.map((p) => p.text)); // asked for together, played as each comes
  work = work.then(async () => {
    const got = await Promise.all(parts.map((p) => speechFor(p.text))); // one request: they come together
    for (let i = 0; i < parts.length; i++) {
      if (gen !== generation) return;
      const s = got[i];
      if (s && (await playMade(s, parts[i].at, gen, o.onWord))) continue;
      // the sentences from here the Mac didn't send are said by the phone in one go, as one synthesis
      let j = i;
      while (j + 1 < parts.length && !got[j + 1]) j++;
      const from = parts[i].at, to = parts[j].at + parts[j].text.length;
      await sayOnDevice(text.slice(from, to), from, gen, o.onWord);
      i = j;
    }
    cue(endContent, () => { spoke(gen); if (gen === generation) o.onDone(); });
  }).catch((e) => {
    synthDone();
    spoke(gen);
    recordDiagnostic("voice.synthesis_failed", { error: String(e).slice(0, 200) });
    if (__DEV__) console.warn("[voice] couldn't say it", e);
    if (gen === generation) o.onDone();
  });
  return true;
}

/** Queues a sentence made on the Mac. False if its audio couldn't be decoded (the phone says it instead). */
async function playMade(s: Speech, base: number, gen: number, onWord: (at: number) => void): Promise<boolean> {
  const buffer = ctx ? await decodeMade(s) : null;
  if (ctx && !buffer) return false;
  if (gen !== generation) return true;
  const c0 = Math.max(contentAt(clock() + 0.03), endContent);
  if (ctx && buffer) {
    const seg: Segment = { buffer, c0, d: s.duration, src: null };
    segments.push(seg);
    playSegment(seg, c0);
  }
  for (const w of s.words) cue(c0 + w.start, () => { if (gen === generation) onWord(base + w.offset); });
  endContent = c0 + s.duration;
  return true;
}
async function decodeMade(s: Speech): Promise<AudioBuffer | null> {
  try {
    const bin = atob(s.mp3);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const decoded = await audioLib!.decodeAudioData(bytes.buffer, SPEECH_SAMPLE_RATE);
    // the decoder keeps the MP3 encoder's lead-in: the speech starts `skip` samples in
    const n = Math.min(Math.round(s.duration * SPEECH_SAMPLE_RATE), decoded.length - s.skip);
    if (!ctx || n <= 0) return null;
    const out = ctx.createBuffer(1, n, SPEECH_SAMPLE_RATE);
    out.copyToChannel(decoded.getChannelData(0).slice(s.skip, s.skip + n), 0);
    return out;
  } catch (e) {
    recordDiagnostic("voice.decode_failed", { text: s.text.slice(0, 80), error: String(e).slice(0, 200) });
    return null;
  }
}

/** Says a sentence with the phone's own Kokoro (loading it the first time). */
async function sayOnDevice(text: string, base: number, gen: number, onWord: (at: number) => void) {
  const model = await onDeviceVoice();
  if (!model) throw new Error("no voice: the Mac's audio didn't come and the phone's Kokoro isn't available");
  if (gen !== generation) return;
  const t0 = Date.now();
  let spoken = 0; // seconds of this text already synthesized: word times count from its first chunk
  synthAlive();
  // Kokoro keeps one "synthesizing" flag. After a repair abandoned a stuck synthesis, that one can still finish
  // later and clear the flag under the next synthesis, which then stops early without an error: the rest of the
  // text is never spoken. So the words reached are checked, and anything left is synthesized again.
  const lastWord = lastWordOffset(text);
  let from = 0, reached = -1, tries = 0, complete = false;
  while (from <= lastWord && tries++ < 3) {
    complete = false;
    const slice = from;
    for await (const chunk of model.synthesize(text.slice(slice), { voice: VOICE, speed: 1 })) {
      synthAlive();
      if (gen !== generation) return;
      complete = !chunk.totalChunks || chunk.chunkIndex + 1 >= chunk.totalChunks; // the generator says how many it planned
      const c0 = Math.max(contentAt(clock() + 0.03), endContent);
      if (ctx) {
        const buffer = ctx.createBuffer(1, chunk.audio.length, chunk.sampleRate);
        buffer.copyToChannel(chunk.audio as Float32Array<ArrayBuffer>, 0);
        const seg: Segment = { buffer, c0, d: chunk.duration, src: null };
        segments.push(seg);
        playSegment(seg, c0);
      }
      for (const w of chunk.words) {
        const at = slice + w.offset;
        reached = Math.max(reached, at);
        cue(c0 + w.start - spoken, () => { if (gen === generation) onWord(base + at); });
      }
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
  if (__DEV__) console.log(`[voice] on the phone: ${spoken.toFixed(1)}s of speech in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

let speaking = 0; // speech queued or playing
/** One speech has been heard to its end (or failed). A stop or repair already set the count back to 0. */
function spoke(gen: number) {
  if (gen !== generation) return;
  speaking = Math.max(0, speaking - 1);
  if (!speaking) releaseSoon("finished");
}

// ---------------------------------------------------------------- narration audio from the Mac
//
// Asked for by the sentence, in batches; kept in memory by its exact words (MP3, about 5 KB a second of speech), the
// most recently used few hundred. Every phone gets the common direction cues at launch. While the Mac can't be reached
// the phone doesn't wait on it for each sentence: it says them itself, and tries the Mac again a little later.
const KEEP = 300;
const SERVER_WAIT_MS = 6_000; // a sentence due now: how long to wait for the Mac before saying it on the phone
const FETCH_MS = 60_000; // the rest of a story the Mac hasn't made yet can take it a while
const SERVER_DOWN_MS = 30_000;
const made = new Map<string, Speech>(); // most recently used last
const asking = new Map<string, Promise<Speech | null>>();
let serverDownUntil = 0;
function keep(s: Speech) {
  made.delete(s.text);
  made.set(s.text, s);
  if (made.size > KEEP) made.delete(made.keys().next().value!);
}

/** Ask the Mac for these sentences now, so they're here when they're said. */
export function prefetchSpeech(texts: string[]) {
  if (Date.now() < serverDownUntil) return;
  const want = [...new Set(texts.map((t) => t.trim()))].filter((t) => t && t.length <= SPEECH_MAX_CHARS && !made.has(t) && !asking.has(t));
  for (let i = 0; i < want.length; i += SPEECH_BATCH) {
    const batch = want.slice(i, i + SPEECH_BATCH);
    const got = fetchSpeech(batch);
    for (const t of batch) asking.set(t, got.then((m) => m.get(t) ?? null).finally(() => asking.delete(t)));
  }
}
async function fetchSpeech(texts: string[]): Promise<Map<string, Speech>> {
  const got = new Map<string, Speech>();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_MS);
  try {
    const r = await fetch(`${HTTP_BASE}/api/speech`, {
      method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
      body: JSON.stringify({ voice: SPEECH_VOICE, texts }),
    });
    if (!r.ok) { recordDiagnostic("voice.server_failed", { status: r.status, sentences: texts.length }); return got; }
    const body = (await r.json()) as { speech?: Speech[] };
    for (const s of body.speech ?? []) if (texts.includes(s.text)) { keep(s); got.set(s.text, s); }
  } catch (e) {
    // out of reach (not just slow): the phone says its sentences itself for a while instead of waiting on each
    if (!controller.signal.aborted) serverDownUntil = Date.now() + SERVER_DOWN_MS;
    recordDiagnostic("voice.server_failed", { error: String(e).slice(0, 200), sentences: texts.length });
  } finally { clearTimeout(timer); }
  return got;
}
/** This sentence's audio from the Mac, if it comes in time; null: the phone says it itself. */
async function speechFor(text: string): Promise<Speech | null> {
  const have = made.get(text);
  if (have) { keep(have); return have; }
  prefetchSpeech([text]);
  const coming = asking.get(text);
  if (!coming) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const s = await Promise.race([coming, new Promise<null>((r) => { timer = setTimeout(() => r(null), SERVER_WAIT_MS); })]);
  clearTimeout(timer);
  return s;
}

/** Test seam: the sentences held from the Mac. */
export const madeSpeech = () => [...made.keys()];
/** How long the Mac's audio for this sentence lasts at 1× (undefined until it's here). For the reader's time left. */
export const speechDuration = (text: string): number | undefined => made.get(text.trim())?.duration;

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


import Constants, { ExecutionEnvironment } from "expo-constants";
import { useSyncExternalStore } from "react";
import type { AudioBufferSourceNode, AudioContext } from "react-native-audio-api";
import type { KokoroTextToSpeech } from "react-native-executorch";

/**
 * The narrator's voice: Kokoro, run on the phone, American English. Text is synthesized in chunks; each chunk is
 * scheduled straight after the audio already queued, so pieces play back to back without a gap. Words are reported
 * as the audio reaches them (for the transcript and for building the next piece in time).
 *
 * XNNPACK runs on the CPU, so it keeps working with the phone locked in a pocket; iOS doesn't let a backgrounded app
 * use the GPU, which the Core ML build may.
 *
 * The native libraries are loaded on demand: Expo Go doesn't have them, and there the system voice keeps narrating.
 */
const VOICE = "af_heart"; // American, the best-rated Kokoro voice
export const VOICE_LABEL = "Kokoro · Heart (American)";

export type VoiceStatus = { state: "off" | "downloading" | "loading" | "ready" | "failed"; progress: number };
let status: VoiceStatus = { state: "off", progress: 0 };
const watchers = new Set<(s: VoiceStatus) => void>();
const setStatus = (s: VoiceStatus) => { status = s; watchers.forEach((f) => f(s)); };
export const voiceStatus = () => status;
export function onVoiceStatus(f: (s: VoiceStatus) => void) { watchers.add(f); return () => { watchers.delete(f); }; }
export const useVoiceStatus = () => useSyncExternalStore(onVoiceStatus, voiceStatus);

let tts: KokoroTextToSpeech<string> | null = null;
let ctx: AudioContext | null = null;

/** Download (first launch only; cached after) and load the model. `silent`: synthesize without any audio output. */
export async function loadVoice(silent: boolean) {
  if (status.state !== "off" && status.state !== "failed") return;
  muted = silent;
  if (Constants.executionEnvironment === ExecutionEnvironment.StoreClient) { // Expo Go: no native Kokoro
    setStatus({ state: "failed", progress: 0 });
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
    const MODEL = models.textToSpeech.KOKORO.EN_US.XNNPACK_FP32;
    setTelemetryEnabled(false);
    setStatus({ state: "downloading", progress: 0 });
    const local = await download(MODEL, { onProgress: (p) => setStatus({ state: "downloading", progress: p }) });
    setStatus({ state: "loading", progress: 1 });
    tts = (await createKokoroTextToSpeech(local)) as KokoroTextToSpeech<string>;
    if (!muted) {
      AudioManager.setSystemOptions({ ios: { category: "playback", mode: "spokenAudio", options: ["duckOthers"] } });
      ctx = new AudioContext({ sampleRate: 24000 });
    }
    setStatus({ state: "ready", progress: 1 });
    if (__DEV__) console.log(`[voice] Kokoro ready in ${((Date.now() - t0) / 1000).toFixed(1)}s${muted ? " (silent)" : ""}`);
  } catch (e) {
    setStatus({ state: "failed", progress: 0 });
    if (__DEV__) console.log(`[voice] Kokoro unavailable, using the system voice: ${String(e).slice(0, 120)}`);
  }
}

/** Resolves true once Kokoro is ready, or false if it failed or isn't ready within `ms` (e.g. first-launch download). */
export function waitForVoice(ms: number): Promise<boolean> {
  if (status.state === "ready") return Promise.resolve(true);
  if (status.state === "failed") return Promise.resolve(false);
  return new Promise((resolve) => {
    const done = (ok: boolean) => { clearTimeout(timer); off(); resolve(ok); };
    const timer = setTimeout(() => done(false), ms);
    const off = onVoiceStatus((s) => { if (s.state === "ready") done(true); else if (s.state === "failed") done(false); });
  });
}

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
let endAt = 0; // when the queued audio ends, on the clock
let sources: AudioBufferSourceNode[] = [];
let cues: { t: number; run: () => void }[] = [];
let ticker: ReturnType<typeof setInterval> | null = null;

function cue(t: number, run: () => void) {
  cues.push({ t, run });
  ticker ??= setInterval(() => {
    const now = clock();
    const due = cues.filter((c) => c.t <= now);
    if (!due.length) return;
    cues = cues.filter((c) => c.t > now);
    due.sort((a, b) => a.t - b.t).forEach((c) => c.run());
    if (!cues.length && ticker) { clearInterval(ticker); ticker = null; }
  }, 40);
}

/**
 * Queue `text` behind whatever is playing. `onWord` gets each word's character offset as it's reached; `onDone` fires
 * when its audio has finished (or synthesis failed). Returns false if the voice isn't ready.
 */
export function speakKokoro(text: string, o: { speed: number; onWord: (at: number) => void; onDone: () => void }): boolean {
  if (!tts || status.state !== "ready") return false;
  const gen = generation;
  const model = tts;
  work = work.then(async () => {
    if (gen !== generation) return;
    const t0 = Date.now();
    let spoken = 0; // seconds of this text already synthesized: word times count from its first chunk
    for await (const chunk of model.synthesize(text, { voice: VOICE, speed: o.speed })) {
      if (gen !== generation) return;
      const at = Math.max(clock() + 0.03, endAt);
      if (ctx) {
        const buffer = ctx.createBuffer(1, chunk.audio.length, chunk.sampleRate);
        buffer.copyToChannel(chunk.audio as Float32Array<ArrayBuffer>, 0);
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(ctx.destination);
        src.start(at);
        sources.push(src);
        src.onended = () => { sources = sources.filter((x) => x !== src); };
      }
      for (const w of chunk.words) cue(at + w.start - spoken, () => { if (gen === generation) o.onWord(w.offset); });
      if (__DEV__ && chunk.chunkIndex === 0) console.log(`[voice] first audio after ${Date.now() - t0} ms`);
      spoken += chunk.duration;
      endAt = at + chunk.duration;
    }
    if (__DEV__) console.log(`[voice] ${spoken.toFixed(1)}s of speech in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    cue(endAt, () => { if (gen === generation) o.onDone(); });
  }).catch((e) => {
    if (__DEV__) console.warn("[voice] synthesis failed", e);
    if (gen === generation) o.onDone();
  });
  return true;
}

/** Stop speaking and drop everything queued. */
export function stopKokoro() {
  generation++;
  tts?.synthesizeStop();
  sources.forEach((s) => { try { s.stop(); } catch { /* already ended */ } });
  sources = [];
  cues = [];
  endAt = 0;
}

export async function pauseKokoro() {
  if (ctx) await ctx.suspend();
  else if (!virtualPaused) { virtualAt = clock(); virtualPaused = true; }
}

export async function resumeKokoro() {
  if (ctx) await ctx.resume();
  else if (virtualPaused) { virtualBase = Date.now(); virtualPaused = false; }
}

virtualBase = Date.now();


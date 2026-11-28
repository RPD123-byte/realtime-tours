import { createHash } from "node:crypto";
import { BANKED_CUES } from "../../shared/clips";
import { partSentences, SPEECH_VOICE, type Speech } from "../../shared/speech";
import type { TileGuide } from "../../shared/types";
import { audit } from "./audit";
import { getSpeech, hasSpeech, saveSpeech, type SpeechRow } from "./db";

// Narration audio, made on this Mac by Kokoro (tts/speak.py) instead of on the phones: about 50× faster than realtime on
// the M4's GPU, so a block's whole story renders in a few seconds, and the phone's CPU stays out of it.
//
// Each sentence is rendered once and kept in the database by its exact words. The story sentences are rendered ahead,
// as Claude writes them and whenever a phone is sent a block; what the phone puts together live (a direction with a
// distance, walking directions) is rendered when it asks, which takes a fraction of a second. A phone asking for
// something now always goes before the rendering ahead.

const PYTHON = process.env.TTS_PYTHON || new URL("../tts/.venv/bin/python", import.meta.url).pathname;
const SCRIPT = new URL("../tts/speak.py", import.meta.url).pathname;
const RENDER_TIMEOUT_MS = 30_000;
const RESTART_MS = 5_000;

export const speechKey = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);
const toWire = (r: SpeechRow): Speech => ({ text: r.text, duration: r.duration, skip: r.skip, words: r.words, mp3: Buffer.from(r.mp3).toString("base64") });

type Job = { id: number; text: string; key: string; urgent: boolean; done: (s: SpeechRow | null) => void };
const urgentJobs: Job[] = [], laterJobs: Job[] = [];
const jobs = new Map<string, { job: Job; result: Promise<SpeechRow | null> }>(); // by key: one render however many ask
let nextId = 1;

// ---- the worker: one Python process, one sentence at a time
let proc: import("bun").Subprocess<"pipe", "pipe", "ignore"> | null = null;
let ready: Promise<boolean> | null = null;
let current: Job | null = null;
let currentTimer: ReturnType<typeof setTimeout> | null = null;
let downUntil = 0;
const waiting = new Map<number, (line: any) => void>();

function startWorker(): Promise<boolean> {
  if (ready) return ready;
  ready = new Promise<boolean>((resolve) => {
    try {
      proc = Bun.spawn([PYTHON, "-I", SCRIPT], { stdin: "pipe", stdout: "pipe", stderr: process.env.TTS_STDERR ? "inherit" : "ignore", env: { ...process.env } } as any);
    } catch (e) {
      audit("speech.worker_failed", { error: String(e).slice(0, 300) });
      return resolve(false);
    }
    const me = proc;
    void (async () => {
      const decoder = new TextDecoder();
      let buf = "", started = false;
      for await (const bytes of me.stdout) {
        buf += decoder.decode(bytes, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
          let msg: any; try { msg = JSON.parse(line); } catch { continue; }
          if (msg.ready) { started = true; console.log(`speech  Kokoro ready on ${msg.device}`); resolve(true); continue; }
          waiting.get(msg.id)?.(msg);
        }
      }
      // the worker ended (crashed, killed): what it was doing fails, and it's started again on the next request
      if (!started) resolve(false);
      if (proc === me) { proc = null; ready = null; downUntil = Date.now() + RESTART_MS; }
      audit("speech.worker_exit", { code: await me.exited });
      for (const [id, f] of waiting) { waiting.delete(id); f({ id, error: "worker exited" }); }
    })();
  });
  return ready;
}

async function pump() {
  if (current || Date.now() < downUntil) { if (!current) setTimeout(pump, downUntil - Date.now()); return; }
  const job = urgentJobs.shift() ?? laterJobs.shift();
  if (!job) return;
  current = job;
  const ok = await startWorker();
  const row = !ok ? null : await new Promise<SpeechRow | null>((resolve) => {
    const finish = (msg: any) => {
      waiting.delete(job.id);
      if (currentTimer) clearTimeout(currentTimer);
      if (!msg || msg.error || typeof msg.mp3 !== "string") {
        audit("speech.render_failed", { text: job.text.slice(0, 200), error: msg?.error });
        return resolve(null);
      }
      resolve({ text: job.text, duration: msg.duration, skip: msg.skip, words: msg.words, mp3: new Uint8Array(Buffer.from(msg.mp3, "base64")) });
    };
    waiting.set(job.id, finish);
    currentTimer = setTimeout(() => { proc?.kill(); finish({ error: "timed out" }); }, RENDER_TIMEOUT_MS);
    proc!.stdin.write(JSON.stringify({ id: job.id, text: job.text }) + "\n");
    proc!.stdin.flush();
  });
  if (!ok) downUntil = Date.now() + RESTART_MS;
  if (row) saveSpeech(SPEECH_VOICE, job.key, row);
  jobs.delete(job.key);
  current = null;
  job.done(row);
  void pump();
}

function render(text: string, urgent: boolean): Promise<SpeechRow | null> {
  const key = speechKey(text);
  const known = jobs.get(key);
  if (known) {
    if (urgent && !known.job.urgent) { // asked for now: moved ahead of the rendering ahead
      known.job.urgent = true;
      const i = laterJobs.indexOf(known.job);
      if (i >= 0) { laterJobs.splice(i, 1); urgentJobs.push(known.job); }
    }
    return known.result;
  }
  let done!: (s: SpeechRow | null) => void;
  const result = new Promise<SpeechRow | null>((r) => { done = r; });
  const job: Job = { id: nextId++, text, key, urgent, done };
  jobs.set(key, { job, result });
  (urgent ? urgentJobs : laterJobs).push(job);
  void pump();
  return result;
}

/** These sentences' audio, rendering any not kept yet (null for one that couldn't be made). */
export async function speech(texts: string[]): Promise<(Speech | null)[]> {
  return Promise.all(texts.map(async (t) => {
    const kept = getSpeech(SPEECH_VOICE, speechKey(t));
    if (kept) return toWire(kept);
    const made = await render(t, true);
    return made ? toWire(made) : null;
  }));
}

/** Render these ahead, behind anything a phone is waiting for. */
export function renderAhead(texts: string[]) {
  for (const t of texts) if (t.trim() && !hasSpeech(SPEECH_VOICE, speechKey(t))) void render(t, false);
}
/** Every sentence of a block's story, in the order it's told. */
export function renderGuideAhead(g: TileGuide | null | undefined) {
  for (const part of g?.story ?? []) renderAhead(partSentences(part.text));
}
/** The common direction cues: every phone needs them from the first minute. */
export const renderCuesAhead = () => renderAhead(BANKED_CUES);

/** Test seam / status: sentences waiting to be rendered. */
export const speechQueue = () => ({ urgent: urgentJobs.length, ahead: laterJobs.length, rendering: !!current });

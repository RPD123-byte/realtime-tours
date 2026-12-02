import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { BANKED_CUES } from "@shared/clips";
import { partSentences, SPEECH_VOICE, type Speech } from "@shared/speech";
import type { TileGuide } from "@shared/types";
import type { AuditLogger } from "../storage/audit";
import type { SpeechRow, TourStore } from "../storage/db";

const DEFAULT_PYTHON = resolve(new URL("../../tts/.venv/bin/python", import.meta.url).pathname);
const DEFAULT_SCRIPT = resolve(new URL("../../tts/speak.py", import.meta.url).pathname);
const RENDER_TIMEOUT_MS = 30_000;
const RESTART_MS = 5_000;

export const speechKey = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);

const toWire = (r: SpeechRow): Speech => ({
  text: r.text,
  duration: r.duration,
  skip: r.skip,
  words: r.words,
  mp3: Buffer.from(r.mp3).toString("base64"),
});

type Job = { id: number; text: string; key: string; urgent: boolean; done: (s: SpeechRow | null) => void };

export interface SpeechServiceOptions {
  store: TourStore;
  audit?: AuditLogger;
  pythonPath?: string;
  scriptPath?: string;
  workerArgs?: string[];
  stderrInherit?: boolean;
}

/**
 * Manages the long-lived Kokoro TTS worker (`tts/speak.py`), with urgent vs. background pre-rendering queues,
 * in-flight deduplication, file-backed MP3 caching, and clean shutdown via `close()`.
 */
export class SpeechService {
  private urgentJobs: Job[] = [];
  private laterJobs: Job[] = [];
  private jobs = new Map<string, { job: Job; result: Promise<SpeechRow | null> }>();
  private nextId = 1;

  private proc: import("bun").Subprocess<"pipe", "pipe", "ignore" | "inherit"> | null = null;
  private ready: Promise<boolean> | null = null;
  private current: Job | null = null;
  private currentTimer: ReturnType<typeof setTimeout> | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private downUntil = 0;
  private closed = false;
  private waiting = new Map<number, (line: Record<string, unknown>) => void>();

  constructor(private readonly opts: SpeechServiceOptions) {}

  private workerCommand(): string[] {
    const py = this.opts.pythonPath ?? process.env.TTS_PYTHON ?? DEFAULT_PYTHON;
    const script = this.opts.scriptPath ?? process.env.TTS_SCRIPT ?? DEFAULT_SCRIPT;
    if (/\.(ts|js|mjs)$/.test(py)) return [process.execPath, py, ...(this.opts.workerArgs ?? [])];
    return [py, "-I", script, ...(this.opts.workerArgs ?? [])];
  }

  private startWorker(): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    if (this.ready) return this.ready;
    this.ready = new Promise<boolean>((resolveReady) => {
      try {
        const stderrMode = (this.opts.stderrInherit ?? Boolean(process.env.TTS_STDERR)) ? "inherit" : "ignore";
        this.proc = Bun.spawn(this.workerCommand(), {
          stdin: "pipe",
          stdout: "pipe",
          stderr: stderrMode,
          env: { ...process.env },
        });
      } catch (e) {
        this.opts.audit?.log("speech.worker_failed", { error: String(e).slice(0, 300) });
        return resolveReady(false);
      }
      const me = this.proc;
      void (async () => {
        const decoder = new TextDecoder();
        let buf = "";
        let started = false;
        for await (const bytes of me.stdout) {
          buf += decoder.decode(bytes, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            let msg: Record<string, unknown>;
            try {
              msg = JSON.parse(line) as Record<string, unknown>;
            } catch {
              continue;
            }
            if (msg.ready) {
              started = true;
              console.log(`speech  Kokoro ready on ${String(msg.device)}`);
              resolveReady(true);
              continue;
            }
            if (typeof msg.id === "number") this.waiting.get(msg.id)?.(msg);
          }
        }
        if (!started) resolveReady(false);
        if (this.proc === me) {
          this.proc = null;
          this.ready = null;
          this.downUntil = Date.now() + RESTART_MS;
        }
        const exitCode = await me.exited;
        if (!this.closed) this.opts.audit?.log("speech.worker_exit", { code: exitCode });
        for (const [id, fn] of this.waiting) {
          this.waiting.delete(id);
          fn({ id, error: "worker exited" });
        }
      })();
    });
    return this.ready;
  }

  private async pump() {
    if (this.closed || this.current) return;
    if (Date.now() < this.downUntil) {
      if (!this.restartTimer) {
        this.restartTimer = setTimeout(() => {
          this.restartTimer = null;
          void this.pump();
        }, this.downUntil - Date.now());
      }
      return;
    }
    const job = this.urgentJobs.shift() ?? this.laterJobs.shift();
    if (!job) return;
    this.current = job;
    const ok = await this.startWorker();
    const row = !ok
      ? null
      : await new Promise<SpeechRow | null>((resolveRow) => {
          const finish = (msg: Record<string, unknown>) => {
            this.waiting.delete(job.id);
            if (this.currentTimer) {
              clearTimeout(this.currentTimer);
              this.currentTimer = null;
            }
            if (!msg || msg.error || typeof msg.mp3 !== "string") {
              this.opts.audit?.log("speech.render_failed", { text: job.text.slice(0, 200), error: msg?.error });
              return resolveRow(null);
            }
            resolveRow({
              text: job.text,
              duration: Number(msg.duration),
              skip: Number(msg.skip),
              words: msg.words as { offset: number; start: number }[],
              mp3: new Uint8Array(Buffer.from(msg.mp3, "base64")),
            });
          };
          this.waiting.set(job.id, finish);
          this.currentTimer = setTimeout(() => {
            this.proc?.kill();
            finish({ error: "timed out" });
          }, RENDER_TIMEOUT_MS);
          this.proc!.stdin.write(JSON.stringify({ id: job.id, text: job.text }) + "\n");
          void this.proc!.stdin.flush();
        });
    if (!ok) this.downUntil = Date.now() + RESTART_MS;
    if (row) this.opts.store.saveSpeech(SPEECH_VOICE, job.key, row);
    this.jobs.delete(job.key);
    this.current = null;
    job.done(row);
    void this.pump();
  }

  private render(text: string, urgent: boolean): Promise<SpeechRow | null> {
    if (this.closed) return Promise.resolve(null);
    const key = speechKey(text);
    const known = this.jobs.get(key);
    if (known) {
      if (urgent && !known.job.urgent) {
        known.job.urgent = true;
        const i = this.laterJobs.indexOf(known.job);
        if (i >= 0) {
          this.laterJobs.splice(i, 1);
          this.urgentJobs.push(known.job);
        }
      }
      return known.result;
    }
    let done!: (s: SpeechRow | null) => void;
    const result = new Promise<SpeechRow | null>((r) => {
      done = r;
    });
    const job: Job = { id: this.nextId++, text, key, urgent, done };
    this.jobs.set(key, { job, result });
    (urgent ? this.urgentJobs : this.laterJobs).push(job);
    void this.pump();
    return result;
  }

  async speech(texts: string[]): Promise<(Speech | null)[]> {
    return Promise.all(
      texts.map(async (t) => {
        const kept = this.opts.store.getSpeech(SPEECH_VOICE, speechKey(t));
        if (kept) return toWire(kept);
        const made = await this.render(t, true);
        return made ? toWire(made) : null;
      }),
    );
  }

  renderAhead(texts: string[]) {
    for (const t of texts) {
      if (t.trim() && !this.opts.store.hasSpeech(SPEECH_VOICE, speechKey(t))) void this.render(t, false);
    }
  }

  renderGuideAhead(g: TileGuide | null | undefined) {
    for (const part of g?.story ?? []) this.renderAhead(partSentences(part.text));
  }

  renderCuesAhead() {
    this.renderAhead(BANKED_CUES);
  }

  queueInfo() {
    return { urgent: this.urgentJobs.length, ahead: this.laterJobs.length, rendering: !!this.current };
  }

  close() {
    this.closed = true;
    if (this.currentTimer) {
      clearTimeout(this.currentTimer);
      this.currentTimer = null;
    }
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    for (const job of [...this.urgentJobs, ...this.laterJobs]) {
      this.jobs.delete(job.key);
      job.done(null);
    }
    this.urgentJobs = [];
    this.laterJobs = [];
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        /* ignore */
      }
      this.proc = null;
      this.ready = null;
    }
  }
}

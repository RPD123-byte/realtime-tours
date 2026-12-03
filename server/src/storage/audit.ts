import { appendFileSync, mkdirSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { format } from "node:util";

const DEFAULT_LOGS_DIR = resolve(new URL("../../data/logs", import.meta.url).pathname);

/**
 * Append-only UTC daily JSONL audit log.
 * Buffers writes asynchronously so hot paths don't block the event loop, with flush() / flushSync() for shutdown and tests.
 */
export class AuditLogger {
  private dirReady = false;
  private buffers = new Map<string, string[]>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight: Promise<void> = Promise.resolve();
  private restoreConsole: (() => void) | null = null;

  constructor(
    public readonly directory: string = DEFAULT_LOGS_DIR,
    private readonly flushIntervalMs: number = 50,
    public readonly enabled: boolean = true,
  ) {}

  private ensureDir() {
    if (this.dirReady) return;
    mkdirSync(this.directory, { recursive: true });
    this.dirReady = true;
  }

  log(event: string, data: unknown) {
    if (!this.enabled) return;
    const ts = new Date().toISOString();
    const file = join(this.directory, `${ts.slice(0, 10)}.jsonl`);
    const line = JSON.stringify({ ts, event, data }) + "\n";
    let list = this.buffers.get(file);
    if (!list) {
      list = [];
      this.buffers.set(file, list);
    }
    list.push(line);
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        void this.flush();
      }, this.flushIntervalMs);
      this.timer.unref?.();
    }
  }

  flushSync() {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.buffers.size) return;
    this.ensureDir();
    for (const [file, lines] of this.buffers) {
      appendFileSync(file, lines.join(""), { mode: 0o600 });
    }
    this.buffers.clear();
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const batch = [...this.buffers.entries()];
    this.buffers.clear();
    if (!batch.length) {
      await this.inflight;
      return;
    }
    const write = this.inflight.then(async () => {
      this.ensureDir();
      for (const [file, lines] of batch) {
        await appendFile(file, lines.join(""), { mode: 0o600 });
      }
    });
    this.inflight = write.catch(() => {});
    await write;
  }

  captureConsole(): () => void {
    if (!this.enabled) return () => {};
    if (this.restoreConsole) return this.restoreConsole;
    const originals = new Map<string, (...args: unknown[]) => void>();
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      const original = console[level].bind(console);
      originals.set(level, original);
      console[level] = (...args: unknown[]) => {
        try {
          this.log(`console.${level}`, { message: format(...args) });
        } catch (error) {
          original("LOG ARCHIVE WRITE FAILED", error);
        }
        original(...args);
      };
    }
    this.restoreConsole = () => {
      for (const [level, fn] of originals) {
        (console as unknown as Record<string, unknown>)[level] = fn;
      }
      this.restoreConsole = null;
    };
    return this.restoreConsole;
  }

  close() {
    this.restoreConsole?.();
    this.flushSync();
  }
}

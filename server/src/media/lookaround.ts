import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { nativeHelperPath, runNativeHelper } from "./native-runner";

const DEFAULT_IMAGES_DIR = resolve(new URL("../../data/img", import.meta.url).pathname);
const MAX_RUNNING = 3;

export class LookAroundService {
  private dirReady = false;
  private running = 0;
  private waiting: (() => void)[] = [];
  private pending = new Map<string, Promise<string | null>>();

  constructor(private readonly dir: string = DEFAULT_IMAGES_DIR) {}

  private ensureDir() {
    if (this.dirReady) return;
    mkdirSync(this.dir, { recursive: true });
    this.dirReady = true;
  }

  /** Returns the JPEG path, or null when Apple has no Look Around coverage for the place. */
  fetch(appleId: string): Promise<string | null> {
    if (!/^[A-Za-z0-9]{6,64}$/.test(appleId)) return Promise.resolve(null);
    this.ensureDir();
    const file = join(this.dir, `${appleId}.jpg`);
    const none = join(this.dir, `${appleId}.none`);
    if (existsSync(file)) return Promise.resolve(file);
    let helperMtime = 0;
    try {
      helperMtime = statSync(nativeHelperPath("apple-lookaround")).mtimeMs;
    } catch {
      /* not built yet */
    }
    if (
      existsSync(none) &&
      Date.now() - statSync(none).mtimeMs < 86_400_000 &&
      statSync(none).mtimeMs > helperMtime
    ) {
      return Promise.resolve(null);
    }
    if (!this.pending.has(appleId)) {
      this.pending.set(
        appleId,
        (async () => {
          if (this.running >= MAX_RUNNING) await new Promise<void>((r) => this.waiting.push(r));
          this.running++;
          try {
            const { code } = await runNativeHelper("apple-lookaround", [appleId, file], 45_000);
            if (code === 0 && existsSync(file)) return file;
            if (code === 2) writeFileSync(none, "");
            return null;
          } finally {
            this.running--;
            this.waiting.shift()?.();
          }
        })().finally(() => this.pending.delete(appleId)),
      );
    }
    return this.pending.get(appleId)!;
  }
}

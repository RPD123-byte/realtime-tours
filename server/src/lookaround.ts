import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";

// Apple Look Around snapshots for Apple Maps places, rendered on demand on the Mac and cached on disk.
const source = new URL("../../scripts/apple-lookaround.swift", import.meta.url).pathname;
const binary = new URL("../data/apple-lookaround", import.meta.url).pathname;
const dir = new URL("../data/img/", import.meta.url).pathname;
mkdirSync(dir, { recursive: true });

const MAX_RUNNING = 3;
let running = 0;
const waiting: (() => void)[] = [];
const pending = new Map<string, Promise<string | null>>();
let built: Promise<void> | undefined;

async function build() {
  try { if (statSync(binary).mtimeMs >= statSync(source).mtimeMs) return; } catch { /* first run */ }
  const p = Bun.spawn(["xcrun", "swiftc", "-parse-as-library", "-swift-version", "6", "-target",
    `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macos26.0`, source, "-o", binary], { stdout: "pipe", stderr: "pipe" });
  const err = await new Response(p.stderr).text();
  if (await p.exited !== 0) throw new Error(`Look Around helper compilation failed: ${err.slice(0, 400)}`);
}

/** Returns the JPEG path, or null when Apple has no Look Around coverage for the place. */
export function lookAround(appleId: string): Promise<string | null> {
  if (!/^[A-Za-z0-9]{6,64}$/.test(appleId)) return Promise.resolve(null);
  const file = `${dir}${appleId}.jpg`, none = `${dir}${appleId}.none`;
  if (existsSync(file)) return Promise.resolve(file);
  // "none" is kept a day, and forgotten when the helper changes (it now looks up to 300 m from the place)
  if (existsSync(none) && Date.now() - statSync(none).mtimeMs < 86400_000 && statSync(none).mtimeMs > statSync(source).mtimeMs) return Promise.resolve(null);
  if (!pending.has(appleId)) {
    pending.set(appleId, (async () => {
      await (built ??= build().catch((e) => { built = undefined; throw e; }));
      if (running >= MAX_RUNNING) await new Promise<void>((r) => waiting.push(r));
      running++;
      try {
        const p = Bun.spawn([binary, appleId, file], { stdout: "ignore", stderr: "pipe" });
        const timer = setTimeout(() => p.kill(), 45_000); // the ring search can take a few dozen requests
        const code = await p.exited;
        clearTimeout(timer);
        if (code === 0 && existsSync(file)) return file;
        if (code === 2) writeFileSync(none, "");
        return null;
      } finally {
        running--;
        waiting.shift()?.();
      }
    })().finally(() => pending.delete(appleId)));
  }
  return pending.get(appleId)!;
}

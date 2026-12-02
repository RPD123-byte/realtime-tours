import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export type NativeHelperName = "apple-places" | "apple-lookaround" | "apple-directions";

const NATIVE_DIR = resolve(new URL("../../native", import.meta.url).pathname);
const RELEASE_BIN_DIR = join(NATIVE_DIR, ".build", "release");

let buildPromise: Promise<void> | undefined;

function newestMtime(dir: string): number {
  let newest = 0;
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) newest = Math.max(newest, newestMtime(full));
      else newest = Math.max(newest, statSync(full).mtimeMs);
    }
  } catch {
    /* ignore */
  }
  return newest;
}

function isBuiltFresh(name: NativeHelperName): boolean {
  const bin = join(RELEASE_BIN_DIR, name);
  if (!existsSync(bin)) return false;
  try {
    const binMtime = statSync(bin).mtimeMs;
    const manifestMtime = statSync(join(NATIVE_DIR, "Package.swift")).mtimeMs;
    const srcMtime = newestMtime(join(NATIVE_DIR, "Sources"));
    return binMtime >= Math.max(manifestMtime, srcMtime);
  } catch {
    return false;
  }
}

export function nativeHelperPath(name: NativeHelperName): string {
  return join(RELEASE_BIN_DIR, name);
}

/** Ensures the SwiftPM MapKit helpers package is built in release mode (at most one build at a time). */
export async function ensureNativeHelper(name: NativeHelperName): Promise<string> {
  if (process.platform !== "darwin") {
    throw new Error(`Apple Maps helper (${name}) requires the Mac server`);
  }
  if (isBuiltFresh(name)) return nativeHelperPath(name);
  if (!buildPromise) {
    buildPromise = (async () => {
      const p = Bun.spawn(["swift", "build", "--package-path", NATIVE_DIR, "-c", "release"], {
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(p.stdout).text(),
        new Response(p.stderr).text(),
        p.exited,
      ]);
      if (code !== 0) {
        throw new Error(`SwiftPM native build failed: ${(stderr || stdout).slice(0, 500)}`);
      }
    })().finally(() => {
      buildPromise = undefined;
    });
  }
  await buildPromise;
  return nativeHelperPath(name);
}

export async function runNativeHelper(
  name: NativeHelperName,
  args: string[],
  timeoutMs: number,
): Promise<{ stdout: string; stderr: string; code: number }> {
  const bin = await ensureNativeHelper(name);
  const proc = Bun.spawn([bin, ...args], { stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return { stdout, stderr, code };
  } finally {
    clearTimeout(timer);
  }
}

import { statSync } from "node:fs";
import type { RouteStep } from "../../shared/types";

// Walking directions from Apple Maps, through a small Swift helper compiled on first use (like the places search).
const source = new URL("../../scripts/apple-directions.swift", import.meta.url).pathname;
const binary = new URL("../data/apple-directions", import.meta.url).pathname;
let built: Promise<void> | undefined;

async function build() {
  try { if (statSync(binary).mtimeMs >= statSync(source).mtimeMs) return; } catch { /* first run */ }
  if (process.platform !== "darwin") throw new Error("Apple Maps directions require the Mac server");
  const p = Bun.spawn(["xcrun", "swiftc", "-parse-as-library", "-swift-version", "6", "-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macos26.0`, source, "-o", binary], { stdout: "pipe", stderr: "pipe" });
  const error = await new Response(p.stderr).text();
  if (await p.exited !== 0) throw new Error(`Apple Maps directions helper compilation failed: ${error.slice(0, 500)}`);
}

const ok = (n: number, max: number) => Number.isFinite(n) && Math.abs(n) <= max;

/** Walking route as steps (end point, length, starting direction), or null when Apple Maps has none. */
export async function walkingRoute(from: { lat: number; lng: number }, to: { lat: number; lng: number }): Promise<RouteStep[] | null> {
  if (![from.lat, to.lat].every((n) => ok(n, 90)) || ![from.lng, to.lng].every((n) => ok(n, 180))) return null;
  await (built ??= build().catch((e) => { built = undefined; throw e; }));
  const t0 = Date.now();
  const p = Bun.spawn([binary, String(from.lat), String(from.lng), String(to.lat), String(to.lng)], { stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => p.kill(), 15_000);
  try {
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    if (code !== 0) { console.log(`route  failed in ${Date.now() - t0} ms: ${err.trim().slice(0, 200)}`); return null; }
    const steps = JSON.parse(out) as RouteStep[];
    console.log(`route  ${steps.length} steps, ${Math.round(steps.reduce((n, s) => n + s.distance_m, 0))} m in ${Date.now() - t0} ms`);
    return steps;
  } finally { clearTimeout(timer); }
}

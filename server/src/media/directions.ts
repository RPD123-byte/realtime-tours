import type { RouteStep } from "@shared/types";
import { runNativeHelper } from "./native-runner";

const ok = (n: number, max: number) => Number.isFinite(n) && Math.abs(n) <= max;

/** Walking route as steps (end point, length, starting direction), or null when Apple Maps has none. */
export async function walkingRoute(
  from: { lat: number; lng: number },
  to: { lat: number; lng: number },
): Promise<RouteStep[] | null> {
  if (![from.lat, to.lat].every((n) => ok(n, 90)) || ![from.lng, to.lng].every((n) => ok(n, 180))) return null;
  const t0 = Date.now();
  const { stdout, stderr, code } = await runNativeHelper(
    "apple-directions",
    [String(from.lat), String(from.lng), String(to.lat), String(to.lng)],
    15_000,
  );
  if (code !== 0) {
    console.log(`route  failed in ${Date.now() - t0} ms: ${stderr.trim().slice(0, 200)}`);
    return null;
  }
  const steps = JSON.parse(stdout) as RouteStep[];
  console.log(`route  ${steps.length} steps, ${Math.round(steps.reduce((n, s) => n + s.distance_m, 0))} m in ${Date.now() - t0} ms`);
  return steps;
}

import { distanceM, type Fix, type LatLng } from "../../shared/geo";

/**
 * How fast you're going, and how often everything that follows you should run.
 *
 * On foot one GPS fix every few metres is plenty; on a bike the same distance passes three or four times faster, so
 * fixes, pressure readings and position reports come more often. Standing still nothing needs to run fast: the GPS
 * drops to its low-power mode (wifi and cell, chip off) and the step counter, which costs next to nothing, wakes it up.
 *
 * Changes are damped so a stop at a crossing or a burst of GPS noise doesn't flip the rates back and forth: speed is a
 * median over the last fixes, each pace has an entry and exit threshold with a gap between them, and a new pace has to
 * hold for a while before it's taken. Waking from still is the one fast change: the first steps restore full GPS.
 */
export type Pace = "still" | "walk" | "bike";
export type Rates = {
  /** Location accuracy: "best" is GPS (no navigation-grade sensor fusion), "balanced" is wifi/cell (about 100 m). */
  gps: "best" | "balanced";
  /** A new fix every this many metres (iOS has no time interval; the distance filter sets the rate). */
  gpsDistanceM: number;
  /** One barometer reading every this many ms (for street level vs. up in a building). */
  barometerMs: number;
  /** Your position goes to the server at most this often. */
  sendFixMs: number;
};
export const RATES: Record<Pace, Rates> = {
  still: { gps: "balanced", gpsDistanceM: 25, barometerMs: 5000, sendFixMs: 30_000 }, // 5 s still: lifts and stairs
  walk: { gps: "best", gpsDistanceM: 6, barometerMs: 5000, sendFixMs: 10_000 },        // ~1 fix / 4 s at 1.4 m/s
  bike: { gps: "best", gpsDistanceM: 12, barometerMs: 2000, sendFixMs: 5000 },         // ~1 fix / 2.5 s at 5 m/s
};

export const STILL_BELOW = 0.3;      // m/s: median speed under this ...
export const STILL_AFTER_MS = 45_000; // ... for this long, moved less than STILL_RADIUS_M, and it's still
export const STILL_RADIUS_M = 15;
export const WAKE_MOVED_M = 30;      // still, then a fix at least this far from where you stopped (more if it's rough): moving
export const WAKE_SPEED = 0.8;
export const WAKE_STEPS = 6;         // still, then this many steps: moving
export const BIKE_ABOVE = 3.0;       // m/s held for BIKE_AFTER_MS: on a bike (a brisk walk is 1.5–2)
export const BIKE_AFTER_MS = 20_000;
export const WALK_BELOW = 2.2;       // m/s held for WALK_AFTER_MS on a bike: walking again (the gap stops flapping)
export const WALK_AFTER_MS = 30_000;
export const QUIET_BIKE_MS = 90_000; // on a bike a red light is not a stop: no fix for this long before it counts
const WINDOW_MS = 20_000;            // speeds in the median
const TRUST_ACC_M = 50;

type Sample = { t: number; speed: number; at: LatLng };

export function createPaceTracker(onChange: (p: Pace, why: string) => void, start: Pace = "walk") {
  let pace: Pace = start;
  let since = 0; // when the candidate pace below started to hold
  let candidate: Pace | null = null;
  let samples: Sample[] = [];
  let last: Fix | null = null;
  let stillAt: (LatLng & { acc: number }) | null = null;

  function set(p: Pace, why: string) {
    if (p === pace) return;
    pace = p; candidate = null; samples = [];
    if (p !== "still") stillAt = null;
    onChange(p, why);
  }
  function median(): number {
    const v = samples.map((s) => s.speed).sort((a, b) => a - b);
    return v.length ? v[Math.floor(v.length / 2)] : 0;
  }
  /** Proposes `p`; it's taken once it has held for `ms`. */
  function hold(p: Pace | null, now: number, ms: number, why: string) {
    if (p == null) { candidate = null; return; }
    if (candidate !== p) { candidate = p; since = now; return; }
    if (now - since >= ms) set(p, why);
  }

  return {
    get: () => pace,
    /** Every fix, before anything else sees it. */
    fix(f: Fix, now = f.ts) {
      const trusted = f.acc == null || f.acc <= TRUST_ACC_M;
      if (pace === "still") {
        // Low-power fixes are often only good to ~65 m: one counts as moving once it's further than both errors allow.
        if (f.acc != null && f.acc > 150) return;
        if ((f.speed ?? 0) >= WAKE_SPEED && (f.acc ?? 0) <= 20) return set("walk", "gps speed");
        if (!stillAt) { stillAt = { lat: f.lat, lng: f.lng, acc: f.acc ?? 0 }; return; }
        const moved = distanceM(stillAt, f), needed = Math.max(WAKE_MOVED_M, (f.acc ?? 0) + stillAt.acc);
        if (moved >= needed) return set("walk", `moved ${Math.round(moved)} m`);
        return;
      }
      if (!trusted) return;
      // The fix's own speed when it has one; otherwise distance over time since the last fix.
      let speed = f.speed != null && f.speed >= 0 ? f.speed : null;
      if (speed == null && last && f.ts > last.ts) speed = distanceM(last, f) / ((f.ts - last.ts) / 1000);
      last = f;
      if (speed == null) return;
      samples.push({ t: now, speed, at: { lat: f.lat, lng: f.lng } });
      samples = samples.filter((s) => now - s.t <= Math.max(WINDOW_MS, STILL_AFTER_MS));
      const recent = samples.filter((s) => now - s.t <= WINDOW_MS);
      const v = recent.length ? recent.map((s) => s.speed).sort((a, b) => a - b)[Math.floor(recent.length / 2)] : median();

      if (pace === "walk") {
        if (v >= BIKE_ABOVE) return hold("bike", now, BIKE_AFTER_MS, `median ${v.toFixed(1)} m/s`);
        // still: slow for the whole stretch, and not drifting across the street (GPS speed reads ~0 in a slow shuffle)
        const span = samples.filter((s) => now - s.t <= STILL_AFTER_MS);
        const oldest = span[0];
        const coversStretch = !!oldest && now - oldest.t >= STILL_AFTER_MS * 0.9;
        const slow = span.every((s) => s.speed < STILL_BELOW);
        const radius = oldest ? Math.max(...span.map((s) => distanceM(oldest.at, s.at))) : Infinity;
        if (coversStretch && slow && radius < STILL_RADIUS_M) { const at = { lat: f.lat, lng: f.lng, acc: f.acc ?? 0 }; set("still", "stopped"); stillAt = at; return; }
        return hold(null, now, 0, "");
      }
      // bike
      return v < WALK_BELOW ? hold("walk", now, WALK_AFTER_MS, `median ${v.toFixed(1)} m/s`) : hold(null, now, 0, "");
    },
    /**
     * No fix for a while. Moving, the GPS reports every few metres, so a long silence means you've stopped: the
     * distance filter holds fixes back until you've moved. `at` is the last fix.
     */
    quiet(now: number, lastFixAt: number, at: Fix | null) {
      const ms = pace === "bike" ? QUIET_BIKE_MS : STILL_AFTER_MS;
      if (pace === "still" || now - lastFixAt < ms) return;
      set("still", `no fix for ${Math.round((now - lastFixAt) / 1000)} s`);
      stillAt = at ? { lat: at.lat, lng: at.lng, acc: at.acc ?? 0 } : null;
    },
    /** Quiet timeout to arm after each fix. */
    quietMs: () => (pace === "bike" ? QUIET_BIKE_MS : STILL_AFTER_MS),
    /** Steps counted since standing still began (the step counter runs only then). */
    steps(n: number) {
      if (pace === "still" && n >= WAKE_STEPS) set("walk", `${n} steps`);
    },
    /** The app came back to the screen: assume you might move, and take a precise fix. */
    wake(why: string) { if (pace === "still") set("walk", why); },
  };
}

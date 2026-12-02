import { Barometer } from "expo-sensors";
import type { Fix } from "../../shared/geo";
import { createLevelTracker, type LevelState } from "./level";
import { onPace, paceRates } from "./location";

// Barometer first (pressure resolves well under a metre); GPS altitude when there is none.
//
// One reading every few seconds, not a stream: iOS ignores the update interval and streams about once a second, so the
// altimeter is switched on for a single reading and off again: every 5 s on foot or standing (stairs, lifts), every 2 s
// on a bike. Altitude comes from pressure, since iOS's relative altitude starts again at 0 each time it's switched on.
let tracker = createLevelTracker();
let smoothed: number | null = null;
let hasBarometer = false;
let running = false;
let gen = 0;
let sub: { remove(): void } | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let unPace: (() => void) | null = null;
let notify: (s: LevelState) => void = () => {};
let pinned: LevelState | null = null; // dev testing (the simulator has no barometer): pretend to be upstairs

/** Smoothing that weighs the same span of time whatever the reading interval (0.3 per second, as at 1 Hz). */
const feed = (a: number, ms: number) => {
  const w = 1 - Math.pow(0.7, ms / 1000);
  smoothed = smoothed == null ? a : smoothed * (1 - w) + a * w;
  tracker.altitude(smoothed);
};
const altitudeOf = (hPa: number) => 44330 * (1 - Math.pow(hPa / 1013.25, 0.1903));

function readOnce() {
  timer = null;
  if (!running || sub) return;
  const ms = paceRates().barometerMs;
  sub = Barometer.addListener(({ pressure }) => {
    sub?.remove(); sub = null;
    if (!running) return;
    feed(altitudeOf(pressure), ms);
    timer = setTimeout(readOnce, ms);
  });
}

export async function startLevel(onChange: (s: LevelState) => void) {
  stopLevel();
  const myGen = ++gen;
  notify = onChange;
  tracker = createLevelTracker((x) => { if (!pinned) onChange(x); });
  smoothed = null;
  hasBarometer = await Barometer.isAvailableAsync().catch(() => false);
  if (!hasBarometer || myGen !== gen) return;
  running = true;
  readOnce();
  // a faster pace takes effect at once, not after the old, longer wait
  unPace = onPace(() => { if (timer) { clearTimeout(timer); timer = setTimeout(readOnce, paceRates().barometerMs); } });
}
export function stopLevel() {
  ++gen;
  running = false;
  sub?.remove(); sub = null;
  if (timer) clearTimeout(timer);
  timer = null;
  unPace?.(); unPace = null;
}

export function levelFix(f: Fix, tileId: string) {
  tracker.position(f, tileId);
  if (!hasBarometer && f.alt != null && f.altAcc != null && f.altAcc <= 8) feed(f.alt, 1000);
}
/** Dev only: pin the level ("up" = inside a building, 2 floors up), or null to go back to the sensors. */
export function pinLevel(s: LevelState | null) {
  pinned = s;
  if (__DEV__) console.log(`[level] ${s ? `pinned ${s.level}` : "back to sensors"}`);
  notify(s ?? tracker.get());
}
export const pinnedLevel = () => pinned;

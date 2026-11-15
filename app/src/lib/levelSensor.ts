import { Barometer } from "expo-sensors";
import type { Fix } from "../../shared/geo";
import { createLevelTracker, type LevelState } from "./level";

// Barometer first (iOS relativeAltitude is accurate to well under a metre); GPS altitude when there is none.
let tracker = createLevelTracker();
let smoothed: number | null = null;
let hasBarometer = false;
let sub: { remove(): void } | null = null;
let notify: (s: LevelState) => void = () => {};
let pinned: LevelState | null = null; // dev testing (the simulator has no barometer): pretend to be upstairs

const feed = (a: number) => { smoothed = smoothed == null ? a : smoothed * 0.7 + a * 0.3; tracker.altitude(smoothed); };

export async function startLevel(onChange: (s: LevelState) => void) {
  notify = onChange;
  tracker = createLevelTracker((x) => { if (!pinned) onChange(x); });
  smoothed = null;
  hasBarometer = await Barometer.isAvailableAsync().catch(() => false);
  if (!hasBarometer) return;
  Barometer.setUpdateInterval(1000);
  sub = Barometer.addListener(({ pressure, relativeAltitude }) => {
    feed(relativeAltitude ?? 44330 * (1 - Math.pow(pressure / 1013.25, 0.1903)));
  });
}
export function stopLevel() { sub?.remove(); sub = null; }

export function levelFix(f: Fix, tileId: string) {
  tracker.position(f, tileId);
  if (!hasBarometer && f.alt != null && f.altAcc != null && f.altAcc <= 8) feed(f.alt);
}
/** Dev only: pin the level ("up" = inside a building, 2 floors up), or null to go back to the sensors. */
export function pinLevel(s: LevelState | null) {
  pinned = s;
  if (__DEV__) console.log(`[level] ${s ? `pinned ${s.level}` : "back to sensors"}`);
  notify(s ?? tracker.get());
}
export const pinnedLevel = () => pinned;

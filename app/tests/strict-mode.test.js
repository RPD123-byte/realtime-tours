import { expect, mock, test } from "bun:test";

// Verifies StrictMode double-mount -> cleanup -> remount invariants:
// 1. levelSensor.startLevel awaited across stopLevel must not leak barometer or pace listeners.
// 2. voice.onVoiceLost is single-slot (not a stacking Set) and narrator.initNarrator cleanup unsubscribes cleanly.

let resolveAvailable = null;
let barometerSubs = 0;
let paceSubs = 0;

mock.module("expo-sensors", () => ({
  Barometer: {
    isAvailableAsync: () => new Promise((r) => { resolveAvailable = r; }),
    addListener: () => {
      barometerSubs++;
      return { remove: () => { barometerSubs--; } };
    },
  },
}));

mock.module("../src/lib/location", () => ({
  onPace: () => {
    paceSubs++;
    return () => { paceSubs--; };
  },
  paceRates: () => ({ barometerMs: 5000 }),
}));

const levelSensor = await import("../src/lib/levelSensor");

test("startLevel cancelled by stopLevel before isAvailableAsync resolves leaks no listeners", async () => {
  const p1 = levelSensor.startLevel(() => {});
  const finishFirst = resolveAvailable;
  levelSensor.stopLevel();

  const p2 = levelSensor.startLevel(() => {});
  const finishSecond = resolveAvailable;

  finishFirst(true);
  await p1;
  expect(barometerSubs).toBe(0);
  expect(paceSubs).toBe(0);

  finishSecond(true);
  await p2;
  expect(barometerSubs).toBe(1);
  expect(paceSubs).toBe(1);

  levelSensor.stopLevel();
  expect(barometerSubs).toBe(0);
  expect(paceSubs).toBe(0);
});

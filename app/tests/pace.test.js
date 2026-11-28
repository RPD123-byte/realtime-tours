import { expect, test } from 'bun:test';
import { createPaceTracker, RATES } from '../src/lib/pace';

// A straight line north from Copenhagen; `m` metres along it at time `t` (ms).
const at = (m, t, speed, acc = 5) => ({ lat: 55.68 + m / 111_320, lng: 12.57, acc, speed, heading: 0, ts: t });
function tracker(start) {
  const changes = [];
  const p = createPaceTracker((pace, why) => changes.push({ pace, why }), start);
  return { p, changes };
}
/** Moves at `mps` for `seconds`, one fix per `every` seconds; returns where it ended. */
function ride(p, from, t0, mps, seconds, every = 2) {
  let m = from;
  for (let s = 0; s <= seconds; s += every) { m = from + mps * s; p.fix(at(m, t0 + s * 1000, mps), t0 + s * 1000); }
  return m;
}

test('rates: faster pace, more often; still is low-power GPS', () => {
  expect(RATES.still.gps).toBe('balanced');
  expect(RATES.walk.gps).toBe('best');
  expect(RATES.bike.barometerMs).toBe(2000);
  expect(RATES.walk.barometerMs).toBe(5000);
  // fixes per second at the typical speed: a bike gets them more often than a walk
  expect(5 / RATES.bike.gpsDistanceM).toBeGreaterThan(1.4 / RATES.walk.gpsDistanceM);
  expect(RATES.bike.sendFixMs).toBeLessThan(RATES.walk.sendFixMs);
});

test('walking, then no fix for 45 s (the distance filter holds them while you stand): still', () => {
  const { p, changes } = tracker();
  ride(p, 0, 0, 1.4, 30);
  p.quiet(60_000, 50_000, null);
  expect(p.get()).toBe('walk'); // 10 s of quiet is a pause, not a stop
  p.quiet(80_000, 30_000, at(42, 30_000, 0));
  expect(p.get()).toBe('still');
  expect(changes.at(-1).why).toMatch(/no fix/);
});

test('standing with GPS jitter still reads as still', () => {
  const { p } = tracker();
  for (let s = 0; s <= 50; s += 3) p.fix(at((s % 2) * 4, s * 1000, 0.1), s * 1000);
  expect(p.get()).toBe('still');
});

test('a short stop at a crossing does not drop the GPS', () => {
  const { p } = tracker();
  const m = ride(p, 0, 0, 1.4, 60);
  for (let s = 0; s <= 20; s += 3) p.fix(at(m, 62_000 + s * 1000, 0), 62_000 + s * 1000);
  ride(p, m, 85_000, 1.4, 30);
  expect(p.get()).toBe('walk');
});

test('still: a handful of steps wakes the GPS at once', () => {
  const { p, changes } = tracker('still');
  p.steps(3);
  expect(p.get()).toBe('still');
  p.steps(6);
  expect(p.get()).toBe('walk');
  expect(changes.at(-1).why).toBe('6 steps');
});

test('still: rough low-power fixes wake only once the move is larger than their error', () => {
  const { p } = tracker('still');
  p.fix(at(0, 0, -1, 65), 0); // where you stopped, by wifi
  p.fix(at(80, 20_000, -1, 65), 20_000); // 80 m on, but both are ±65 m: could be noise
  expect(p.get()).toBe('still');
  p.fix(at(160, 40_000, -1, 65), 40_000);
  expect(p.get()).toBe('walk');
});

test('walk to bike needs speed held for 20 s; bike to walk has a lower bar and a longer hold', () => {
  const { p } = tracker();
  let m = ride(p, 0, 0, 5, 10);
  expect(p.get()).toBe('walk'); // a 10 s sprint is not a bike
  m = ride(p, m, 12_000, 5, 30);
  expect(p.get()).toBe('bike');
  m = ride(p, m, 44_000, 2.5, 40); // slowing to 2.5 m/s: between the bars, stays a bike
  expect(p.get()).toBe('bike');
  m = ride(p, m, 86_000, 1.4, 20);
  expect(p.get()).toBe('bike'); // 20 s of walking pace is not yet 30
  ride(p, m, 108_000, 1.4, 20);
  expect(p.get()).toBe('walk');
});

test('on a bike a red light is not a stop', () => {
  const { p } = tracker('bike');
  p.quiet(60_000, 0, null);
  expect(p.get()).toBe('bike');
  p.quiet(95_000, 0, null);
  expect(p.get()).toBe('still');
});

test('opening the app wakes the GPS from still', () => {
  const { p } = tracker('still');
  p.wake('opened');
  expect(p.get()).toBe('walk');
});

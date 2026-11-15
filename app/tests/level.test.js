import { expect, test } from 'bun:test';
import { createLevelTracker } from '../src/lib/level';
const base = { lat: 55.6813, lng: 12.5755, acc: 6, speed: 1.4, ts: 0 };
const east = (m, extra = {}) => ({ ...base, lng: base.lng + m / 62700, ...extra });

test('climbing stairs (lots of rise, little walking) is "up"; coming back down is street again', () => {
  const changes = [];
  const t = createLevelTracker((s) => changes.push(s.level));
  t.position(base, 'A'); t.altitude(10);
  t.position(east(3, { speed: 0.2, acc: 25 }), 'A');
  for (const a of [11.5, 13, 14.5]) t.altitude(a);
  expect(t.get().level).toBe('up');
  expect(t.get().rise).toBeCloseTo(4.5);
  t.altitude(10.8);
  expect(t.get().level).toBe('street');
  expect(changes).toEqual(['up', 'street']);
});

test('walking up a sloped street never counts as being in a building', () => {
  const t = createLevelTracker();
  t.position(base, 'A'); t.altitude(10);
  for (let m = 10; m <= 120; m += 10) { t.position(east(m), 'A'); t.altitude(10 + m * 0.08); } // 8% hill, 9.6 m climb
  expect(t.get().level).toBe('street');
});

test('a slow climb on a hill without good GPS is still judged by grade, not height alone', () => {
  const t = createLevelTracker();
  t.position(base, 'A'); t.altitude(10);
  t.position(east(60, { speed: 0.3, acc: 30 }), 'A'); t.altitude(14.5); // 4.5 m over 60 m = 7.5%
  expect(t.get().level).toBe('street');
});

test('entering a new block resets the baseline to street level', () => {
  const t = createLevelTracker();
  t.position(base, 'A'); t.altitude(10);
  t.position(east(2, { speed: 0 }), 'A'); t.altitude(16);
  expect(t.get().level).toBe('up');
  t.position(east(5), 'B'); // reached the next block on foot
  expect(t.get().level).toBe('street');
  t.altitude(16.5);
  expect(t.get().level).toBe('street');
});

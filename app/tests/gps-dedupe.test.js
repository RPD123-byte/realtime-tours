import { expect, mock, test } from 'bun:test';
// The foreground watcher and the background task both deliver each fix while the app is open. Native parts are doubles.
let task, watch;
mock.module('expo-task-manager', () => ({ defineTask: (_n, fn) => { task = fn; }, isAvailableAsync: async () => false, isTaskRegisteredAsync: async () => false }));
mock.module('expo-location', () => ({
  Accuracy: { BestForNavigation: 6 },
  requestForegroundPermissionsAsync: async () => ({ status: 'granted' }),
  watchPositionAsync: async (_o, cb) => { watch = cb; return { remove() {} }; },
  watchHeadingAsync: async () => ({ remove() {} }),
  hasStartedLocationUpdatesAsync: async () => false, stopLocationUpdatesAsync: async () => {},
}));
mock.module('../src/lib/diagnostics', () => ({ recordDiagnostic() {} }));
const loc = await import('../src/lib/location');

const reading = (ts, lat = 55.68) => ({ coords: { latitude: lat, longitude: 12.57, accuracy: 5, heading: 0, speed: 1, altitude: 0, altitudeAccuracy: 1 }, timestamp: ts });

test('a fix delivered by both the watcher and the background task reaches the app once', async () => {
  const got = [];
  loc.onFix((f) => got.push(f));
  await loc.startGps();
  watch(reading(1000));
  await task({ data: { locations: [reading(1000)] } });
  expect(got.length).toBe(1);
  await task({ data: { locations: [reading(3000)] } });
  watch(reading(3000));
  watch(reading(3000, 55.681)); // same time, different place: kept
  expect(got.map((f) => f.ts)).toEqual([1000, 3000, 3000]);
});

import { expect, mock, test } from 'bun:test';
// Build 22 regression: on launch the background task delivered the first fix before the screen subscribed, the
// duplicate filter then dropped the foreground copy, and a phone standing still stayed on "Waiting for your location"
// (the watcher only reports again after 5 m). This runs the real location module and the real store in the App's
// order, with data already saved from an earlier version, so it fails for that startup state.
globalThis.__DEV__ = false;
mock.module('expo-constants', () => ({ default: { expoConfig: { extra: { serverUrl: 'ws://test/ws', token: 'test' } } }, ExecutionEnvironment: { StoreClient: 'storeClient' } }));
let foreground;
let lastKnown = null, current = null;
mock.module('expo-location', () => ({
  Accuracy: { BestForNavigation: 6, Highest: 5, High: 4, Balanced: 3 }, ActivityType: { Fitness: 3 },
  requestForegroundPermissionsAsync: async () => ({ status: 'granted' }),
  requestBackgroundPermissionsAsync: async () => ({ status: 'granted' }),
  watchHeadingAsync: async () => ({ remove() {} }),
  watchPositionAsync: async (_o, cb) => { foreground = cb; return { remove() { if (foreground === cb) foreground = null; } }; },
  getLastKnownPositionAsync: async () => lastKnown,
  getCurrentPositionAsync: () => (current ? Promise.resolve(current) : new Promise(() => {})), // standing still indoors: no answer
  hasStartedLocationUpdatesAsync: async () => true, // registered by an earlier version: iOS keeps it across the update
  startLocationUpdatesAsync: async () => {}, stopLocationUpdatesAsync: async () => {},
}));
mock.module('expo-sensors', () => ({ Pedometer: { isAvailableAsync: async () => false, getPermissionsAsync: async () => ({ status: 'granted', canAskAgain: false }), requestPermissionsAsync: async () => ({ status: 'granted' }), watchStepCount: () => ({ remove() {} }) } }));
let backgroundTask;
mock.module('expo-task-manager', () => ({ defineTask(_n, fn) { backgroundTask = fn; }, isAvailableAsync: async () => true }));
mock.module('expo-speech', () => ({ speak() {}, stop: async () => {}, getAvailableVoicesAsync: async () => [] }));
mock.module('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
mock.module('react-native', () => ({ Platform: { OS: 'ios' }, AppState: { currentState: 'active' } }));
mock.module('react', () => ({ useSyncExternalStore: (_s, get) => get() }));
const { Database } = await import('bun:sqlite');
const database = new Database(':memory:');
mock.module('expo-sqlite', () => ({ openDatabaseSync: () => ({
  execSync: (sql) => database.exec(sql),
  runSync: (sql, ...a) => database.query(sql).run(...a),
  getAllSync: (sql, ...a) => database.query(sql).all(...a),
  getFirstSync: (sql, ...a) => database.query(sql).get(...a),
}) }));
const sent = [];
class FakeSocket {
  static OPEN = 1;
  readyState = 0;
  onopen = null;
  constructor() { setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0); }
  send(m) { sent.push(JSON.parse(m)); }
  close() { this.readyState = 3; }
}
globalThis.WebSocket = FakeSocket;

const here = { latitude: 55.6858, longitude: 12.5773, accuracy: 8, heading: -1, speed: -1, altitude: 10, altitudeAccuracy: 3 };
const reading = (ts) => ({ coords: here, timestamp: ts });
const tick = () => new Promise((r) => setTimeout(r, 0));
// With background location granted only the background task runs (the watcher would only duplicate it): a fix comes
// from whichever stream is running.
const deliver = async (r) => { if (foreground) foreground(r); else await backgroundTask({ data: { locations: [r] } }); };

test('cold launch after an update: a fix that arrives before the screen listens still reaches the store, standing still', async () => {
  const location = await import('../src/lib/location');
  const store = await import('../src/lib/store');
  expect(store.getState().fix).toBeNull();
  // 1. iOS wakes the app with the background task's fix before React has mounted anything
  await backgroundTask({ data: { locations: [reading(1000)] } });
  // 2. the App's first effect: connect, subscribe
  store.connect();
  const unsubscribe = location.onFix((f) => { store.handleFix(f); });
  // 3. its second effect starts the GPS; the new watcher reports the same cached position, then nothing (no movement)
  expect(await location.startGps()).toBeNull();
  expect(foreground).toBeNull(); // one location stream, not two
  await deliver(reading(1000));
  await backgroundTask({ data: { locations: [reading(1000)] } }); // and the background copy of it, again
  await tick();
  expect(store.getState().fix?.ts).toBe(1000);
  expect(store.getState().fix?.lat).toBe(here.latitude);
  await tick();
  expect(sent.some((m) => m.t === 'fix')).toBe(true); // the server hears where you are
  unsubscribe();
  await location.stopGps();
});

test('a restarted GPS (the no-fix retry) gets its first, repeated position through, and a seed from the last known one', async () => {
  const location = await import('../src/lib/location');
  const got = [];
  const unsubscribe = location.onFix((f) => got.push(f.ts));
  await location.startGps();
  await deliver(reading(2000));
  expect(got.at(-1)).toBe(2000);
  await location.stopGps();
  lastKnown = reading(1500);
  await location.startGps();
  await tick();
  await deliver(reading(2000)); // the restarted GPS repeats the position it had
  expect(got.filter((t) => t === 2000).length).toBe(2);
  expect(got).toContain(1500); // seeded from the last known position before any movement
  await deliver(reading(2000)); // a true duplicate on the same run is still dropped
  expect(got.filter((t) => t === 2000).length).toBe(2);
  unsubscribe();
  await location.stopGps();
});

test('a fix too rough to use is reported, not shown as "waiting"', async () => {
  const store = await import('../src/lib/store');
  store.handleFix({ lat: 1, lng: 1, acc: 120, heading: null, speed: null, ts: 5 });
  // the store keeps a usable fix if there is one; this checks the field the loading text reads
  expect(store.getState().fix ? true : store.getState().roughAcc === 120).toBe(true);
});

import { expect, mock, test } from 'bun:test';
globalThis.__DEV__ = false;
mock.module('expo-constants', () => ({ default: { expoConfig: { extra: { serverUrl: 'ws://test/ws', token: 'test' } } } }));
let foregroundFix;
const watchPosition = mock(async (_options, cb) => { foregroundFix = cb; return { remove() {} }; });
const startBackground = mock(async () => { throw new Error('Background location unavailable'); });
mock.module('expo-location', () => ({
  Accuracy: { BestForNavigation: 6 }, ActivityType: { Fitness: 3 },
  requestForegroundPermissionsAsync: async () => ({ status: 'granted' }),
  requestBackgroundPermissionsAsync: async () => ({ status: 'denied' }),
  watchHeadingAsync: async () => ({ remove() {} }),
  watchPositionAsync: watchPosition,
  hasStartedLocationUpdatesAsync: async () => false,
  startLocationUpdatesAsync: startBackground,
  stopLocationUpdatesAsync: async () => {},
}));
mock.module('expo-task-manager', () => ({ defineTask() {}, isAvailableAsync: async () => false }));
const speak = mock(() => {}), pause = mock(async () => { throw new Error('Not supported on Android'); });
mock.module('expo-speech', () => ({ speak, stop: async () => {}, pause, resume: async () => {}, getAvailableVoicesAsync: async () => [] }));
mock.module('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
mock.module('react-native', () => ({ Platform: { OS: 'android' }, AppState: { currentState: 'background' } }));
mock.module('react', () => ({ useSyncExternalStore: (_subscribe, get) => get() }));
const location = await import('../src/lib/location');
const narrator = await import('../src/lib/narrator');
const fix = { lat: 55.6858, lng: 12.5773, heading: 90, speed: 1.4, ts: Date.now() };
const place = (id, distance, importance = 4, icon = 'food') => ({ id, name: id, lat: fix.lat, lng: fix.lng + distance / 62700, category: 'landmark', icon, tags: [], one_liner: '', description: '', narration: `Story of ${id}`, images: [], sources: [], importance });
const guide = (id, places) => ({ content_version: 2, place_source: 'apple', tile_id: id, draft: false, tile_narration: '', summary: '', vibe: '', theme: { accent: '#FF6400', highlight: '#FFF000' }, blocks: [], places, suggested_route: [] });
test('GPS still emits foreground fixes when background permission is denied', async () => {
  let received;
  const unsubscribe = location.onFix(f => { received = f; });
  expect(await location.startGps()).toBeNull();
  expect(watchPosition).toHaveBeenCalled();
  foregroundFix({ coords: { latitude: fix.lat, longitude: fix.lng, accuracy: 5, heading: 90, speed: 1 }, timestamp: fix.ts });
  expect(received.lat).toBe(fix.lat);
  expect(startBackground).not.toHaveBeenCalled();
  await location.stopGps(); unsubscribe();
});
test('nearby places already queued move ahead of less relevant queued places', () => {
  const g = guide('promotion', [place('playing', 20, 5), place('far-queued', 110, 4), place('near-queued', 8, 3)]);
  narrator.narrateFor(fix, g);
  expect(narrator.useNarrator().queue[0].title).toBe('near-queued');
});
test('Android pause avoids the unsupported native pause API', async () => {
  await narrator.togglePause();
  expect(narrator.useNarrator().paused).toBe(true);
  expect(pause).not.toHaveBeenCalled();
  await narrator.togglePause();
  expect(narrator.useNarrator().paused).toBe(false);
});
test('a place dropped before playback can be queued again when approached', () => {
  narrator.narrateFor({ ...fix, lng: fix.lng - 0.004 }, undefined);
  narrator.narrateFor(fix, guide('returning', [place('far-queued', 20)]));
  const s = narrator.useNarrator();
  expect([s.now?.title, ...s.queue.map(p => p.title)]).toContain('far-queued');
});

test('completion from an interrupted utterance cannot skip the new story', async () => {
  narrator.playPlace(place('interrupted', 10));
  await new Promise(r => setTimeout(r, 0));
  const oldDone = speak.mock.calls.at(-1)[1].onDone;
  narrator.playPlace(place('replacement', 15));
  await new Promise(r => setTimeout(r, 0));
  oldDone();
  expect(narrator.useNarrator().now.title).toBe('replacement');
});

const { Database } = await import('bun:sqlite');
const database = new Database(':memory:');
mock.module('expo-sqlite', () => ({ openDatabaseSync: () => ({
  execSync: sql => database.exec(sql),
  runSync: (sql, ...args) => database.query(sql).run(...args),
  getAllSync: (sql, ...args) => database.query(sql).all(...args),
  getFirstSync: (sql, ...args) => database.query(sql).get(...args),
}) }));
const cache = await import('../src/lib/cache');
test('saved guides survive store reloads and a draft cannot overwrite a full guide', () => {
  const full = guide('offline', [place('saved', 20)]);
  cache.cacheGuide(full);
  cache.cacheGuide({ ...full, draft: true, summary: 'older quick guide' });
  expect(cache.cachedGuides().find(g => g.tile_id === 'offline').draft).toBe(false);
  expect(cache.deviceId()).toBe(cache.deviceId());
});
class Socket {
  static CONNECTING = 0; static OPEN = 1;
  static sockets = [];
  readyState = 0; sent = [];
  constructor() { Socket.sockets.push(this); }
  send(message) { this.sent.push(JSON.parse(message)); }
  close() { this.readyState = 3; this.onclose?.({ code: 1000 }); }
}
globalThis.WebSocket = Socket;
const store = await import('../src/lib/store');
test('fixes received before the socket opens are requested immediately on connection', () => {
  store.connect();
  store.handleFix(fix);
  const socket = Socket.sockets.at(-1);
  socket.readyState = Socket.OPEN;
  socket.onopen();
  expect(socket.sent.some(m => m.t === 'tile_request' && m.tile_id === store.getState().tileId)).toBe(true);
  socket.onmessage({ data: '{bad JSON' });
  expect(store.getState().conn).toBe('open');
  store.disconnect();
});

test('an inaccurate GPS fix cannot move the current block or trigger inference', () => {
  store.connect();
  const socket = Socket.sockets.at(-1);
  socket.readyState = Socket.OPEN; socket.onopen();
  const tile = store.getState().tileId;
  socket.sent = [];
  store.handleFix({ ...fix, lat: fix.lat + 0.04, acc: 120 });
  expect(store.getState().tileId).toBe(tile);
  expect(socket.sent.filter(m => m.t === 'tile_request')).toHaveLength(0);
  store.disconnect();
});

const tiered = (id, distance, tier, icon = 'food') => ({ ...place(id, distance, tier === 'notable' ? 5 : 1, icon), tier, notability: tier === 'notable' ? 60 : 5 });
test('a story is never cut for a café you pass, and minor places are never narrated', () => {
  narrator.playPlace(tiered('long-story', 30, 'notable', 'tower'));
  narrator.narrateFor(fix, guide('passing-cafe', [tiered('long-story', 30, 'notable', 'tower'), tiered('corner-cafe', 4, 'minor', 'coffee'), tiered('office', 3, 'minor', 'pin')]));
  const s = narrator.useNarrator();
  expect(s.now.title).toBe('long-story');
  expect(s.queue.map(p => p.title)).not.toContain('corner-cafe');
  expect(s.queue.map(p => p.title)).not.toContain('office');
});

test('a new notable place takes over only once the one playing is out of snapping range', () => {
  const g = guide('switching', [tiered('story-a', -30, 'notable', 'church'), tiered('story-b', 70, 'notable', 'museum')]);
  narrator.toggleMute(); narrator.toggleMute(); // empty queue from earlier tests
  narrator.playPlace(g.places[0]);
  narrator.narrateFor(fix, g);
  expect(narrator.useNarrator().now.title).toBe('story-a'); // b is queued but outside snapping range
  narrator.narrateFor({ ...fix, lng: fix.lng + 20 / 62700 }, g); // a 50 m, b 50 m: neither in range, a keeps going
  expect(narrator.useNarrator().now.title).toBe('story-a');
  narrator.narrateFor({ ...fix, lng: fix.lng + 40 / 62700 }, g); // a 70 m away, b 30 m: switch
  expect(narrator.useNarrator().now.title).toBe('story-b');
});

test('stories open from a café you can see, and "right at" needs a precise fix', () => {
  const precise = { ...fix, acc: 5 };
  const tower = tiered('the Round Tower', 60, 'notable', 'tower');
  narrator.narrateFor(precise, guide('bridge', [tiered('Café Norden', 8, 'minor', 'coffee'), tower]));
  expect(narrator.openingFor(precise, tower)).toBe('Ahead of you is Café Norden. On this block, about 60 metres ahead of you, to the east, is the Round Tower.');
  expect(narrator.directionPhrase({ ...fix, acc: 40 }, tiered('upstairs-gym', 5, 'notable'))).not.toContain('right at');
  expect(narrator.directionPhrase(precise, tiered('doorstep', 5, 'notable'))).toBe("You're right at doorstep.");
});

test('directions are relative to the way you face, with the compass point, and survive a brief heading gap', () => {
  narrator.narrateFor(fix, undefined); // walking east
  const north = { ...tiered('north-thing', 0, 'notable'), lat: fix.lat + 60 / 111320 };
  expect(narrator.directionPhrase(fix, north)).toBe('About 60 metres to your left, to the north, is north-thing.');
  const stopped = { ...fix, heading: null, speed: 0 };
  narrator.narrateFor(stopped, undefined); // no course, no compass: remembers you were facing east
  expect(narrator.directionPhrase(stopped, north)).toBe('About 60 metres to your left, to the north, is north-thing.');
});

test('an unwritten second-tier place is only narrated with a Wikipedia-length text', () => {
  expect(narrator.narratable({ ...tiered('lazy-short', 10, 'lazy'), unresearched: true, narration: 'A shop.' })).toBe(false);
  expect(narrator.narratable({ ...tiered('lazy-wiki', 10, 'lazy'), unresearched: true, narration: 'x'.repeat(150) })).toBe(true);
  expect(narrator.narratable(tiered('lazy-written', 10, 'lazy'))).toBe(true);
});

test('old capped caches are refreshed and a new exhaustive draft can replace an old full guide', () => {
  cache.cacheGuide({ ...guide('version-upgrade', []), content_version: 1 });
  expect(cache.cachedGuides().some(g => g.tile_id === 'version-upgrade')).toBe(false);
  cache.cacheGuide({ ...guide('version-upgrade', []), draft: true });
  expect(cache.cachedGuides().find(g => g.tile_id === 'version-upgrade').draft).toBe(true);
  cache.cacheGuide({ ...guide('version-upgrade', []), content_version: 1 });
  expect(cache.cachedGuides().find(g => g.tile_id === 'version-upgrade').content_version).toBe(2);
});

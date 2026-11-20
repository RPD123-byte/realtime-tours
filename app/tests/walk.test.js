import { expect, mock, test } from 'bun:test';
globalThis.__DEV__ = false;
mock.module('expo-constants', () => ({ default: { expoConfig: { extra: { serverUrl: 'ws://test/ws', token: 'test' } } }, ExecutionEnvironment: { StoreClient: 'storeClient' } }));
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
const speak = mock(() => {}), pause = mock(async () => {});
mock.module('expo-speech', () => ({ speak, stop: async () => {}, pause, resume: async () => {}, getAvailableVoicesAsync: async () => [] }));
mock.module('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
// Kokoro never loads here, so these tests run on the system voice it falls back to
mock.module('react-native-executorch', () => ({
  models: { textToSpeech: { KOKORO: { EN_US: { XNNPACK_FP32: { voices: {} } } } } },
  download: async () => { throw new Error('no model in tests'); },
  createKokoroTextToSpeech: async () => { throw new Error('no model in tests'); },
  setTelemetryEnabled() {},
}));
mock.module('react-native-audio-api', () => ({ AudioContext: class {}, AudioManager: { setSystemOptions() {} } }));
mock.module('react-native', () => ({ Platform: { OS: 'ios' }, AppState: { currentState: 'background' } }));
mock.module('react', () => ({ useSyncExternalStore: (_subscribe, get) => get() }));
const { Database } = await import('bun:sqlite');
const database = new Database(':memory:');
mock.module('expo-sqlite', () => ({ openDatabaseSync: () => ({
  execSync: sql => database.exec(sql),
  runSync: (sql, ...args) => database.query(sql).run(...args),
  getAllSync: (sql, ...args) => database.query(sql).all(...args),
  getFirstSync: (sql, ...args) => database.query(sql).get(...args),
}) }));
const location = await import('../src/lib/location');
const narrator = await import('../src/lib/narrator');
const fix = { lat: 55.6858, lng: 12.5773, heading: 90, speed: 1.4, ts: Date.now() };
const place = (id, distance, importance = 4, icon = 'food') => ({ id, name: id, lat: fix.lat, lng: fix.lng + distance / 62700, category: 'landmark', icon, tags: [], one_liner: '', description: '', narration: `Story of ${id}`, images: [], sources: [], importance });
const guide = (id, places) => ({ content_version: 9, place_source: 'apple', tile_id: id, draft: false, tile_narration: '', summary: '', theme: { accent: '#FF6400', highlight: '#FFF000' }, blocks: [], places });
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
test('pause holds the system voice where it is, and resume carries on', async () => {
  await narrator.togglePause();
  expect(narrator.useNarrator().paused).toBe(true);
  expect(pause).toHaveBeenCalled();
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
  narrator.clearQueue(); // empty queue from earlier tests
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

test('up in a building: no announcement, no directions, no snapping; back on the street, directions return', () => {
  narrator.clearQueue();
  const here = tiered('Studenterhuset', 5, 'notable', 'coffee');
  const tower = tiered('the Round Tower', 65, 'notable', 'tower');
  narrator.narrateFor(fix, guide('upstairs', [here, tower]));
  const before = narrator.useNarrator().queue.length;
  narrator.setLevel({ level: 'up', rise: 7 });
  expect(narrator.useNarrator().queue.length).toBe(before);
  expect(JSON.stringify(narrator.useNarrator())).not.toContain('floors up');
  expect(narrator.directionPhrase(fix, here)).toBe('');
  expect(narrator.openingFor(fix, tower)).toBe('');
  narrator.setLevel({ level: 'street', rise: 0.5 });
  expect(narrator.directionPhrase({ ...fix, acc: 5 }, tower)).toContain('ahead of you');
});

test('a story that started far away is not cut by a nearby place while you stand still; shop padding is never narrated', () => {
  narrator.clearQueue();
  const far = tiered('far-square', 100, 'notable', 'square');
  narrator.narrateFor(fix, guide('stand-still', [far]));
  expect(narrator.useNarrator().now.title).toBe('far-square');
  const chain = { ...tiered('juice-chain', 20, 'notable', 'coffee'), notability: 10 };
  const near = tiered('near-church', 25, 'notable', 'church');
  narrator.narrateFor(fix, guide('stand-still', [far, chain, near]));
  expect(narrator.useNarrator().now.title).toBe('far-square');
  expect(narrator.useNarrator().queue.map((q) => q.title)).toEqual(['near-church']);
});

test('an unwritten second-tier place is only narrated with a Wikipedia-length text', () => {
  expect(narrator.narratable({ ...tiered('lazy-short', 10, 'lazy'), unresearched: true, narration: 'A shop.' })).toBe(false);
  expect(narrator.narratable({ ...tiered('lazy-wiki', 10, 'lazy'), notability: 20, unresearched: true, narration: 'x'.repeat(150) })).toBe(true);
  expect(narrator.narratable({ ...tiered('lazy-written', 10, 'lazy'), notability: 20 })).toBe(true);
});

test('old capped caches are refreshed and a new exhaustive draft can replace an old full guide', () => {
  cache.cacheGuide({ ...guide('version-upgrade', []), content_version: 1 });
  expect(cache.cachedGuides().some(g => g.tile_id === 'version-upgrade')).toBe(false);
  cache.cacheGuide({ ...guide('version-upgrade', []), draft: true });
  expect(cache.cachedGuides().find(g => g.tile_id === 'version-upgrade').draft).toBe(true);
  cache.cacheGuide({ ...guide('version-upgrade', []), content_version: 1 });
  expect(cache.cachedGuides().find(g => g.tile_id === 'version-upgrade').content_version).toBe(9);
});

test('a block narrative is told in order; where a place is goes right after its name, worked out just before it is said', async () => {
  narrator.clearQueue();
  const tower = tiered('the Round Tower', 60, 'notable', 'tower'), church = tiered('Trinity Church', 90, 'notable', 'church');
  const g = { ...guide('story-block', [tower, church]), story: [
    { text: 'This corner was the university quarter.' },
    { place_id: tower.id, text: 'Christian IV built the Round Tower as an observatory, and the Round Tower still has its ramp.' },
    { place_id: church.id, text: 'The loft of Trinity Church once held the university library, and students climbed up to it every single day.' },
  ] };
  narrator.narrateFor({ ...fix, acc: 50 }, g);
  let s = narrator.useNarrator();
  expect(s.now.title).toBe('This block');
  expect(s.queue.map((i) => i.title)).toEqual(['the Round Tower', 'Trinity Church']);
  await new Promise((r) => setTimeout(r, 0));
  speak.mock.calls.at(-1)[1].onDone();
  await new Promise((r) => setTimeout(r, 0));
  // the direction goes in right after the first mention, and the voice gets the whole sentence at once
  expect(speak.mock.calls.at(-1)[0]).toBe('Christian IV built the Round Tower, ahead of you, as an observatory, and the Round Tower still has its ramp.');
  expect(narrator.useNarrator().now.title).toBe('the Round Tower');
  speak.mock.calls.at(-1)[1].onDone();
  await new Promise((r) => setTimeout(r, 0));
  // the church is 90 m away, so it's "around the block"
  expect(speak.mock.calls.at(-1)[0]).toBe('The loft of Trinity Church, around the block, once held the university library, and students climbed up to it every single day.');
  s = narrator.useNarrator();
  expect(s.queue).toEqual([]);
});

test('half a sentence is never spoken on its own: the next piece joins it, and is built ten words before what came before ends', async () => {
  narrator.clearQueue();
  const hall = tiered('Regensen', 30, 'notable', 'museum');
  const text = 'Students have lived in these rooms since 1623 and keep their old customs. Every spring they still gather in the courtyard of Regensen to sing.';
  narrator.narrateFor({ ...fix, acc: 50 }, { ...guide('long-piece', [hall]), story: [{ place_id: hall.id, text }] });
  await new Promise((r) => setTimeout(r, 0));
  const piece = speak.mock.calls.at(-1);
  expect(piece[0]).toBe('Students have lived in these rooms since 1623 and keep their old customs.');
  const n = speak.mock.calls.length;
  piece[1].onBoundary({ charIndex: 10 }); // early on: too soon
  expect(speak.mock.calls.length).toBe(n);
  piece[1].onBoundary({ charIndex: piece[0].indexOf('since') }); // ten words from the end
  expect(speak.mock.calls.at(-1)[0]).toBe('Every spring they still gather in the courtyard of Regensen, ahead of you, to sing.');
});

test('the narrative keeps its written order when you walk up to a place', () => {
  narrator.clearQueue();
  const a = tiered('Far Museum', -90, 'notable', 'museum'), b = tiered('Near Statue', 100, 'notable', 'statue');
  const g = { ...guide('story-snap', [a, b]), story: [{ text: 'Intro.' }, { place_id: a.id, text: 'Museum.' }, { place_id: b.id, text: 'Statue.' }] };
  narrator.narrateFor(fix, g);
  expect(narrator.useNarrator().queue.map((i) => i.title)).toEqual(['Far Museum', 'Near Statue']);
  narrator.narrateFor({ ...fix, acc: 5, lng: fix.lng + 80 / 62700 }, g); // statue 20 m away
  expect(narrator.useNarrator().queue.map((i) => i.title)).toEqual(['Far Museum', 'Near Statue']); // still the story's order
});

test('streamed parts play as they arrive; the quick per-place fallback waits for the story', () => {
  narrator.clearQueue();
  const gate = tiered('Old Gate', 70, 'notable', 'monument');
  const quick = { ...guide('streaming', [gate]), draft: true };
  narrator.narrateFor(fix, quick); // quick guide, story not written yet: nothing to say for now
  expect(narrator.useNarrator().now).toBe(null);
  narrator.narrateFor(fix, { ...quick, story: [{ text: 'The gate was built for a king.' }], streaming: true });
  expect(narrator.useNarrator().now?.body).toBe('The gate was built for a king.'); // first part plays at once
  narrator.narrateFor(fix, { ...quick, story: [{ text: 'The gate was built for a king.' }, { place_id: gate.id, text: 'Its bricks came from Lübeck.' }], streaming: true });
  expect(narrator.useNarrator().queue.map((i) => i.body)).toEqual(['Its bricks came from Lübeck.']);
  narrator.narrateFor(fix, { ...quick, draft: false, story: [{ text: 'The gate was built for a king.' }, { place_id: gate.id, text: 'Its bricks came from Lübeck.' }] });
  expect(narrator.useNarrator().queue).toHaveLength(1); // the final guide re-sends the same parts: nothing doubled
  // an old full guide with no story still gets the quick per-place narration
  narrator.clearQueue();
  narrator.narrateFor(fix, guide('no-story', [tiered('Old Wall', 70, 'notable', 'monument')]));
  expect(narrator.useNarrator().now?.title).toBe('Old Wall');
});

test('accelerated simulation reports actual travel speed so cycling prefetch can be exercised', () => {
  let received;
  const unsubscribe=location.onFix(f=>{received=f;});
  location.startSim(5);
  location.stopSim();
  unsubscribe();
  expect(received.speed).toBe(7);
});

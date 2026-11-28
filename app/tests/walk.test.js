import { expect, mock, setSystemTime, test } from 'bun:test';
globalThis.__DEV__ = false;
mock.module('expo-constants', () => ({ default: { expoConfig: { extra: { serverUrl: 'ws://test/ws', token: 'test' } } }, ExecutionEnvironment: { StoreClient: 'storeClient' } }));
let foregroundFix;
const watchPosition = mock(async (_options, cb) => { foregroundFix = cb; return { remove() {} }; });
const startBackground = mock(async () => { throw new Error('Background location unavailable'); });
mock.module('expo-location', () => ({
  Accuracy: { BestForNavigation: 6, Highest: 5, High: 4, Balanced: 3 }, ActivityType: { Fitness: 3 },
  requestForegroundPermissionsAsync: async () => ({ status: 'granted' }),
  requestBackgroundPermissionsAsync: async () => ({ status: 'denied' }),
  watchHeadingAsync: async () => ({ remove() {} }),
  watchPositionAsync: watchPosition,
  hasStartedLocationUpdatesAsync: async () => false,
  startLocationUpdatesAsync: startBackground,
  stopLocationUpdatesAsync: async () => {},
}));
mock.module('expo-sensors', () => ({ Pedometer: { isAvailableAsync: async () => false, getPermissionsAsync: async () => ({ status: 'granted', canAskAgain: false }), requestPermissionsAsync: async () => ({ status: 'granted' }), watchStepCount: () => ({ remove() {} }) } }));
let backgroundTask;
mock.module('expo-task-manager', () => ({ defineTask(_name, fn) { backgroundTask = fn; }, isAvailableAsync: async () => false }));
const speak = mock(() => {}), pause = mock(async () => true), resume = mock(async () => {}), stopVoice = mock(() => {});
mock.module('expo-speech', () => ({ speak, stop: async () => {}, pause, resume: async () => {}, getAvailableVoicesAsync: async () => [] }));
mock.module('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
// Walking rules use a ready voice double; voice-startup.test covers the real readiness boundary.
mock.module('../src/lib/voice', () => ({
  VOICE_LABEL: 'Kokoro · Heart (American)',
  voiceStatus: () => ({ state: 'ready', progress: 1 }),
  onVoiceStatus: () => () => {}, loadVoice: async () => {}, stopKokoro: stopVoice,
  pauseKokoro: pause, resumeKokoro: resume, checkVoice: async () => {}, onVoiceLost: () => () => {}, setKokoroRate() {}, prefetchSpeech() {},
  speakKokoro: (text, options) => {
    speak(text, { onDone: options.onDone, onBoundary: event => options.onWord(event.charIndex) });
    return true;
  },
}));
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
test('pause holds the Kokoro voice where it is, and resume carries on', async () => {
  await narrator.togglePause();
  expect(narrator.useNarrator().paused).toBe(true);
  expect(pause).toHaveBeenCalled();
  await narrator.togglePause();
  expect(narrator.useNarrator().paused).toBe(false);
});
const tick = () => new Promise(r => setTimeout(r, 0));
const startLong = async (id) => {
  narrator.playPlace({ ...place(id, 10), narration: `${id} first sentence is here. Second sentence follows now. Third one ends it.` });
  await tick();
  return speak.mock.calls.at(-1);
};
test('pause is immediate mid-passage: no more speech is queued while paused, and resume continues the same story', async () => {
  const [text, o] = await startLong('midway');
  pause.mockClear(); resume.mockClear();
  o.onBoundary({ charIndex: 4 }); // a few words in
  const calls = speak.mock.calls.length;
  await narrator.togglePause();
  expect(narrator.useNarrator().paused).toBe(true);
  expect(pause).toHaveBeenCalledTimes(1);
  expect(speak.mock.calls.length).toBe(calls); // nothing new handed to the voice
  await narrator.togglePause();
  expect(resume).toHaveBeenCalledTimes(1);
  expect(narrator.useNarrator().now.title).toBe('midway');
  expect(text).toContain('midway');
});
test('rapid taps: each sees the one before, and the audio ends in the state the button shows', async () => {
  await startLong('rapid');
  pause.mockClear(); resume.mockClear();
  const a = narrator.togglePause(), b = narrator.togglePause(), c = narrator.togglePause();
  await Promise.all([a, b, c]);
  expect(narrator.useNarrator().paused).toBe(true); // three taps: paused
  expect(pause).toHaveBeenCalledTimes(1); // the undone first pause and its resume never touch the audio
  expect(resume).not.toHaveBeenCalled();
  const d = narrator.togglePause(), e = narrator.togglePause();
  await Promise.all([d, e]);
  expect(narrator.useNarrator().paused).toBe(true);
  await narrator.togglePause();
  expect(narrator.useNarrator().paused).toBe(false);
  expect(resume).toHaveBeenCalledTimes(1);
});
test('when the audio cannot be held in place, pause stops it and resume speaks again from the current word', async () => {
  const [text, o] = await startLong('unheld');
  o.onBoundary({ charIndex: text.indexOf('here.') });
  pause.mockImplementationOnce(async () => false);
  stopVoice.mockClear();
  const calls = speak.mock.calls.length;
  await narrator.togglePause();
  expect(stopVoice).toHaveBeenCalled(); // silenced now, not at the end of the passage
  o.onDone(); // a stale end report from the stopped audio
  expect(speak.mock.calls.length).toBe(calls);
  expect(narrator.useNarrator().now.title).toBe('unheld');
  await narrator.togglePause();
  await tick(); await tick();
  expect(speak.mock.calls.at(-1)[0]).toStartWith('here.');
  expect(narrator.useNarrator().paused).toBe(false);
});
test('skipping or picking a place while paused releases the held audio and plays the new one', async () => {
  await startLong('held');
  await narrator.togglePause();
  stopVoice.mockClear();
  narrator.playPlace(place('picked', 12));
  await tick();
  expect(stopVoice).toHaveBeenCalled(); // the voice's stop also lets go of the held clock
  expect(narrator.useNarrator().paused).toBe(false);
  expect(speak.mock.calls.at(-1)[0]).toContain('picked');
});
test('fixes delivered by the background location task reach the same listeners as foreground ones; a task error is logged, not thrown', async () => {
  const got = [];
  const off = location.onFix((f) => got.push(f));
  await tick(); got.length = 0; // a new listener is first handed the latest fix (see startup.test)
  await backgroundTask({ data: { locations: [{ coords: { latitude: 47.05, longitude: 8.31, accuracy: 4, heading: 90, speed: 1.2, altitude: 440, altitudeAccuracy: 3 }, timestamp: 1 }] } });
  await backgroundTask({ error: new Error('kCLErrorDomain 1'), data: null });
  off();
  expect(got).toEqual([{ lat: 47.05, lng: 8.31, acc: 4, heading: 90, speed: 1.2, ts: 1, alt: 440, altAcc: 3 }]);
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
  expect(narrator.openingFor(precise, tower)).toBe('Ahead of you is Café Norden. Close by, about 60 metres ahead of you, to the east, is the Round Tower.');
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
  narrator.narrateFor({ ...fix, acc: 5 }, g); // a precise fix: a 50 m-uncertain one can't say which side a place is on
  speak.mock.calls.at(-1)[1].onDone();
  await new Promise((r) => setTimeout(r, 0));
  // the direction goes in right after the first mention, and the voice gets the whole sentence at once
  expect(heard(2)).toBe("Christian IV built the Round Tower as an observatory, and the Round Tower still has its ramp. That's about 60 metres ahead.");
  expect(narrator.useNarrator().now.title).toBe('the Round Tower');
  speak.mock.calls.slice(-2).forEach((c) => c[1].onDone()); // the sentence and its cue
  await new Promise((r) => setTimeout(r, 0));
  // 90 m ahead is said as such: a distance never becomes "around the block"
  expect(heard(2)).toBe("The loft of Trinity Church once held the university library, and students climbed up to it every single day. That's about 90 metres ahead.");
  s = narrator.useNarrator();
  expect(s.queue).toEqual([]);
});

test('half a sentence is never spoken on its own: the next piece joins it, and is built ten words before what came before ends', async () => {
  narrator.clearQueue();
  const hall = tiered('Regensen', 30, 'notable', 'museum');
  const text = 'Students have lived in these rooms since 1623 and keep their old customs. Every spring they still gather in the courtyard of Regensen to sing.';
  narrator.narrateFor({ ...fix, acc: 50 }, { ...guide('long-piece', [hall]), story: [{ place_id: hall.id, text }] });
  narrator.narrateFor({ ...fix, acc: 5 }, undefined); // precise by the time the name comes up
  await new Promise((r) => setTimeout(r, 0));
  const piece = speak.mock.calls.at(-1);
  expect(piece[0]).toBe('Students have lived in these rooms since 1623 and keep their old customs.');
  const n = speak.mock.calls.length;
  piece[1].onBoundary({ charIndex: 10 }); // early on: too soon
  expect(speak.mock.calls.length).toBe(n);
  piece[1].onBoundary({ charIndex: piece[0].indexOf('since') }); // ten words from the end
  expect(heard(2)).toBe("Every spring they still gather in the courtyard of Regensen to sing. That's about 30 metres ahead.");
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

test('walking clearly away from what a part is about stops it at once, drops later parts about it, and ignores its stale audio', async () => {
  // the walking direction is a mean over the last 8 s: earlier tests' eastward fixes must be out of that window,
  // or they outvote this walk west and the bridge ahead comes out "behind you"
  narrator.forgetHeading();
  narrator.clearQueue();
  const here = tiered('Harbour Hall', 0, 'notable', 'museum'), ahead = tiered('Old Bridge', -250, 'notable', 'monument');
  const g = { ...guide('leave-subject', [here, ahead]), story: [
    { place_id: here.id, text: 'Harbour Hall was a customs house.' },
    { text: 'Its clock was cast in 1820.' }, // names nothing: carries on Harbour Hall
    { place_id: ahead.id, text: 'Old Bridge was rebuilt after the flood.' },
  ] };
  const at = (m) => ({ ...fix, lng: fix.lng - m / 62700, acc: 5, heading: 270 }); // walking west
  narrator.narrateFor(at(0), g);
  await new Promise((r) => setTimeout(r, 0));
  expect(narrator.useNarrator().now.title).toBe('Harbour Hall');
  const stale = speak.mock.calls.at(-1)[1].onDone;
  const calls = speak.mock.calls.length;
  narrator.narrateFor(at(60), g); // within its leave distance: keeps going
  expect(narrator.useNarrator().now.title).toBe('Harbour Hall');
  narrator.narrateFor(at(140), g);
  narrator.narrateFor(at(145), g); // two precise fixes well away from it
  await new Promise((r) => setTimeout(r, 0));
  const s = narrator.useNarrator();
  // the clock part is about Harbour Hall too, so it's dropped; Old Bridge (105 m ahead) is what plays next
  expect(s.now.title).toBe('Old Bridge');
  expect(s.queue).toEqual([]);
  const handed = speak.mock.calls.slice(calls).map((c) => c[0]);
  expect(handed[0]).toBe('Old Bridge was rebuilt after the flood.');
  expect(handed[1]).toBe("That's about 100 metres ahead."); // its cue is its own sentence; you walk west, toward it
  expect(handed.length).toBe(2);
  stale(); // the cut Harbour Hall audio finishing late must not skip Old Bridge
  expect(narrator.useNarrator().now.title).toBe('Old Bridge');
  narrator.forgetHeading();
});

test('leaving a part with nothing relevant queued goes quiet rather than finishing the old story', async () => {
  narrator.clearQueue();
  const hall = tiered('Corn Exchange', 0, 'notable', 'museum');
  const g = { ...guide('leave-to-silence', [hall]), story: [{ place_id: hall.id, text: 'The Corn Exchange traded grain until 1950.' }, { text: 'Its roof leaked for decades.' }] };
  const at = (m) => ({ ...fix, lng: fix.lng + m / 62700, acc: 4, heading: 90 });
  narrator.narrateFor(at(0), g);
  await new Promise((r) => setTimeout(r, 0));
  narrator.narrateFor(at(150), undefined); // the next block's guide isn't here yet
  narrator.narrateFor(at(155), undefined);
  const s = narrator.useNarrator();
  expect(s.now).toBeNull();
  expect(s.queue).toEqual([]);
});

// ---------------------------------------------------------------- live directions while a story plays
// The fake voice reports words only when a test says so, standing in for Kokoro's audible word timings: a cue is worked
// out when the voice reaches the last ~10 words of the audio it already has, so "time" here is word reports.
const { offset: move } = await import('../shared/geo');
const sentNow = () => speak.mock.calls.at(-1);
/** The last few things handed to the voice, as one text: a cue is its own sentence, handed over on its own. */
const heard = (n = 3) => speak.mock.calls.slice(-n).map((c) => c[0]).join(' ');
/** The sentence before a cue clip: the one whose last words time the next piece. */
const nearEndOfSentence = () => { const c = speak.mock.calls.findLast((x) => !/^That's /.test(x[0])); c[1].onBoundary({ charIndex: c[0].length - 1 }); };
const nearEnd = () => nearEndOfSentence();
const tower = (at) => ({ ...tiered('Clock Tower', 0, 'notable', 'tower'), lat: at.lat, lng: at.lng });
const TEXT = 'Look for the Clock Tower before the wide harbour opens up in front of you. Merchants once set their watches by the Clock Tower every single morning before trading began. Sailors could see the Clock Tower from far out on the water at dusk.';
const start = { ...fix, acc: 5, heading: 90, speed: 1.4 }; // walking east
const along = (m, extra = {}) => ({ ...start, ...move(start, 90, m), ...extra });
const X = move(move(start, 90, 60), 0, 25); // 25 m north of the path, 60 m along: passes on your left

async function startStory(id, place, text = TEXT) {
  narrator.clearQueue();
  const g = { ...guide(id, [place]), story: [{ place_id: place.id, text }] };
  narrator.narrateFor(along(0), g);
  await new Promise((r) => setTimeout(r, 0));
  return g;
}

test('walking past a place, each later mention says where it is now: ahead to the left, then to your left, then behind you to the left', async () => {
  let t = Date.now(); setSystemTime(t);
  const g = await startStory('live-past', tower(X));
  expect(heard(2)).toBe("Look for the Clock Tower before the wide harbour opens up in front of you. That's about 60 metres ahead to your left.");
  narrator.narrateFor(along(60), g); // beside it by the time the voice nears the end of that sentence
  setSystemTime(t += 13_000); nearEnd();
  expect(heard(2)).toBe("Merchants once set their watches by the Clock Tower every single morning before trading began. That's about 20 metres to your left.");
  narrator.narrateFor(along(90), g);
  setSystemTime(t += 13_000); nearEnd();
  expect(heard(2)).toBe("Sailors could see the Clock Tower from far out on the water at dusk. That's about 40 metres behind you to the left.");
  setSystemTime();
});

test('standing still, later mentions add nothing: no repeated cue when the place is still on the same side', async () => {
  let t = Date.now(); setSystemTime(t);
  const g = await startStory('live-still', tower(X));
  narrator.narrateFor(along(0), g);
  setSystemTime(t += 20_000); nearEnd();
  expect(sentNow()[0]).toBe('Merchants once set their watches by the Clock Tower every single morning before trading began.');
  setSystemTime(t += 20_000); nearEnd();
  expect(sentNow()[0]).toBe('Sailors could see the Clock Tower from far out on the water at dusk.');
  setSystemTime();
});

test('a change of side within 12 s of the last cue waits: no cue on every GPS tick', async () => {
  let t = Date.now(); setSystemTime(t);
  const g = await startStory('live-soon', tower(X));
  narrator.narrateFor(along(60), g);
  setSystemTime(t += 5_000); nearEnd();
  expect(heard()).not.toContain("That's about 20 metres to your left.");
  narrator.narrateFor(along(90), g);
  setSystemTime(t += 13_000); nearEnd();
  expect(heard()).toContain("That's about 40 metres behind you to the left.");
  setSystemTime();
});

test('turning (walking a new way for a few seconds) before a queued cue is reached changes it; once handed to the voice, that audio is not rewritten', async () => {
  let t = Date.now(); setSystemTime(t);
  const place = tower(move(start, 0, 35)); // 35 m north
  const g = await startStory('live-turn', place);
  expect(heard()).toContain("That's about 30 metres to your left."); // facing east
  // the next sentence isn't built yet (the voice hasn't reached its last words): you turn to face north meanwhile
  const before = speak.mock.calls.length;
  setSystemTime(t += 13_000);
  for (let i = 0; i < 4; i++) { setSystemTime(t += 1_000); narrator.narrateFor(along(0, { heading: 0 }), g); } // a few seconds walking north
  expect(speak.mock.calls.length).toBe(before); // nothing new was synthesized while the voice was busy
  nearEnd();
  expect(heard()).toContain("That's about 30 metres ahead.");
  // turning again after that sentence was given to the voice doesn't change what it is already saying
  const handed = sentNow()[0];
  narrator.narrateFor(along(0, { heading: 180 }), g);
  expect(speak.mock.calls.at(-1)[0]).toBe(handed);
  setSystemTime();
});

test('a slow voice (word reports late) delays the cue until it is needed, so it uses the position at that time', async () => {
  let t = Date.now(); setSystemTime(t);
  const g = await startStory('live-slow', tower(X));
  const queued = speak.mock.calls.length;
  for (let m = 2; m <= 90; m += 2) { setSystemTime(t += 1_500); narrator.narrateFor(along(m), g); } // a minute of fixes while playback lags
  expect(speak.mock.calls.length).toBe(queued); // no cue was worked out from any of them yet
  nearEnd();
  expect(heard()).toContain("That's about 40 metres behind you to the left."); // from the latest fix, not the story's start
  setSystemTime();
});

test('no heading: compass points; a poor fix: no cue at all, and a later mention may give one once the fix is good', async () => {
  let t = Date.now(); setSystemTime(t);
  const place = tower(move(start, 0, 40));
  narrator.clearQueue();
  setSystemTime(t += 3_600_000); // the last heading seen (in earlier tests too) is long forgotten
  const g = { ...guide('live-uncertain', [place]), story: [{ place_id: place.id, text: TEXT }] };
  narrator.narrateFor({ ...along(0), heading: null, speed: 0, acc: 45 }, g);
  await new Promise((r) => setTimeout(r, 0));
  // 45 m uncertain, 40 m away: says nothing, so no cue sentence follows the first one
  expect(speak.mock.calls.at(-1)[0]).toBe('Look for the Clock Tower before the wide harbour opens up in front of you.');
  narrator.narrateFor({ ...along(0), heading: null, speed: 0, acc: 5 }, g);
  setSystemTime(t += 13_000); nearEnd();
  expect(heard()).toContain("That's about 40 metres to the north."); // precise now, but which way you face is unknown
  setSystemTime();
});

test('the opening line and the inline cues use the same eight directions', () => {
  const { directionTo, cueDirection } = require('../shared/subject');
  narrator.setLevel({ level: 'street', rise: 0 });
  for (let b = 0; b < 360; b += 22.5) {
    const p = { name: 'P', ...move(start, b + 7, 30) };
    narrator.narrateFor(along(0), undefined);
    expect(narrator.relativeDirection(along(0), p)).toBe(cueDirection(directionTo(along(0), [p], 90)));
  }
  const seen = new Set([0, 45, 90, 135, 180, 225, 270, 315].map((b) => cueDirection(directionTo(along(0), [{ name: 'P', ...move(start, 90 + b, 30) }], 90))));
  expect([...seen]).toEqual(['ahead of you', 'ahead to your right', 'to your right', 'behind you to the right', 'behind you', 'behind you to the left', 'to your left', 'ahead to your left']);
});

test('a wobbling GPS course while walking straight does not flip the cue from side to side', async () => {
  let t = Date.now(); setSystemTime(t);
  const g = await startStory('live-wobble', tower(move(move(start, 90, 20), 180, 30))); // ahead-right, then behind-right
  for (const [i, h] of [70, 115, 75, 110, 95, 60, 120, 90].entries()) { setSystemTime(t += 1_000); narrator.narrateFor(along(10 + i, { heading: h }), g); }
  setSystemTime(t += 13_000);
  narrator.narrateFor(along(18), g); // the mean course over the last 8 s is still about east
  nearEnd();
  expect(heard()).toContain("That's about 30 metres to your right."); // 8 m short of level with it: to the right, not "behind"
  setSystemTime();
});

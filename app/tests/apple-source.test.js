import { expect, mock, test } from 'bun:test';
import { Database } from 'bun:sqlite';
const db = new Database(':memory:');
mock.module('react-native', () => ({ Platform: { OS: 'ios' } }));
mock.module('react', () => ({ useSyncExternalStore: (_subscribe, get) => get() }));
mock.module('expo-constants', () => ({ default: { expoConfig: { extra: { serverUrl: 'ws://test/ws', token: 'test' } } } }));
mock.module('expo-sqlite', () => ({ openDatabaseSync: () => ({ execSync: sql => db.exec(sql),
  runSync: (sql, ...args) => db.query(sql).run(...args), getAllSync: (sql, ...args) => db.query(sql).all(...args),
  getFirstSync: (sql, ...args) => db.query(sql).get(...args) }) }));
const cache = await import('../src/lib/cache');
const guide = (source, draft = false) => ({ tile_id: '3945:30992', content_version: 8, place_source: source, draft, places: [], blocks: [], summary: '', tile_narration: '', theme: { accent: '#112233', highlight: '#EEEEEE' } });
test('iPhone cache drops OpenStreetMap guides and accepts a fresh Apple draft over an old OSM full guide', () => {
  cache.cacheGuide(guide('osm'));
  expect(cache.cachedGuides()).toHaveLength(0);
  cache.cacheGuide(guide('apple', true));
  expect(cache.cachedGuides()[0].place_source).toBe('apple');
  expect(cache.cachedGuides()[0].draft).toBe(true);
  cache.cacheGuide(guide('apple'));
  cache.cacheGuide(guide('apple', true));
  expect(cache.cachedGuides()[0].draft).toBe(false);
});
class Socket {
  static CONNECTING = 0; static OPEN = 1; static sockets = [];
  readyState = 0; sent = [];
  constructor() { Socket.sockets.push(this); }
  send(s) { this.sent.push(JSON.parse(s)); }
  close() { this.readyState = 3; this.onclose?.({ code: 1000 }); }
}
globalThis.WebSocket = Socket;
const store = await import('../src/lib/store');
test('iPhone explicitly requests Apple search and ignores wrong-provider results', () => {
  store.connect(); const socket = Socket.sockets.at(-1);
  socket.readyState = Socket.OPEN; socket.onopen();
  expect(socket.sent.find(m => m.t === 'hello').map_source).toBe('apple');
  const before = store.getState().tiles['3945:30992'].guide;
  socket.onmessage({ data: JSON.stringify({ t: 'tile_ready', tile_id: '3945:30992', guide: { ...guide('osm'), summary: 'wrong source' } }) });
  expect(store.getState().tiles['3945:30992'].guide).toBe(before);
  socket.onmessage({ data: JSON.stringify({ t: 'tile_ready', tile_id: '3945:30992', guide: { ...guide('apple'), summary: 'Apple listing' } }) });
  expect(store.getState().tiles['3945:30992'].guide.summary).toBe('Apple listing');
  store.disconnect();
});

test('streamed story parts are added to the block, and a mid-stream guide update keeps them', () => {
  store.connect(); const socket = Socket.sockets.at(-1);
  socket.readyState = Socket.OPEN; socket.onopen();
  const say = (m) => socket.onmessage({ data: JSON.stringify(m) });
  say({ t: 'tile_ready', tile_id: '3945:30993', guide: { ...guide('apple', true), tile_id: '3945:30993' } });
  say({ t: 'story_part', tile_id: '3945:30993', index: 0, part: { text: 'First.' } });
  say({ t: 'story_part', tile_id: '3945:30993', index: 1, part: { text: 'Second.' } });
  let g = store.getState().tiles['3945:30993'].guide;
  expect(g.story.map((p) => p.text)).toEqual(['First.', 'Second.']);
  expect(g.streaming).toBe(true);
  say({ t: 'tile_ready', tile_id: '3945:30993', guide: { ...guide('apple', true), tile_id: '3945:30993', summary: 'quick guide again' } });
  g = store.getState().tiles['3945:30993'].guide;
  expect(g.summary).toBe('quick guide again');
  expect(g.story.map((p) => p.text)).toEqual(['First.', 'Second.']);
  say({ t: 'tile_ready', tile_id: '3945:30993', guide: { ...guide('apple'), tile_id: '3945:30993', story: [{ text: 'First.' }, { text: 'Second.' }, { text: 'Third.' }] } });
  g = store.getState().tiles['3945:30993'].guide;
  expect(g.story).toHaveLength(3);
  expect(g.streaming).toBeUndefined();
  store.disconnect();
});

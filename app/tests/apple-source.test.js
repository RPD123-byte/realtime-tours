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
const guide = (source, draft = false) => ({ tile_id: '3945:30992', content_version: 9, place_source: source, draft, places: [], blocks: [], summary: '', tile_narration: '', theme: { accent: '#112233', highlight: '#EEEEEE' } });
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

test('a street catalog replaces grid requests and keeps one block active across the old grid edge', () => {
  store.connect(); const socket = Socket.sockets.at(-1);
  socket.readyState = Socket.OPEN; socket.onopen();
  const area = {id:'block-0000000000000001',name:'Rue Example · Rue Test',source:'osm-streets',
    bounds:{south:48.86,north:48.863,west:2.35,east:2.354},
    polygon:[{lat:48.86,lng:2.35},{lat:48.86,lng:2.354},{lat:48.863,lng:2.354},{lat:48.863,lng:2.35}]};
  store.handleFix({lat:48.861,lng:2.351,acc:5,speed:0,ts:Date.now()});
  socket.sent=[];
  socket.onmessage({data:JSON.stringify({t:'areas',areas:[area]})});
  expect(store.getState().tileId).toBe(area.id);
  expect(socket.sent.some(m=>m.t==='tile_request' && m.tile_id===area.id && m.priority==='high')).toBe(true);
  store.handleFix({lat:48.862,lng:2.353,acc:5,speed:0,ts:Date.now()});
  expect(store.getState().tileId).toBe(area.id);
  socket.onmessage({data:JSON.stringify({t:'tile_ready',tile_id:area.id,guide:{...guide('apple'),tile_id:area.id,area}})});
  expect(cache.cachedGuides().find(g=>g.tile_id===area.id).area).toEqual(area);
  store.disconnect();
});

test('the server research-time budget extends the next GPS prefetch without changing the voice', async () => {
  const {tileIdAt,offset}=await import('../shared/geo');
  store.connect(); const socket=Socket.sockets.at(-1);
  socket.readyState=Socket.OPEN;socket.onopen();
  const fix={lat:50,lng:5,acc:5,speed:7,heading:90,ts:Date.now()};
  store.handleFix(fix);
  const far=offset(fix,90,1890),farId=tileIdAt(far.lat,far.lng);
  expect(socket.sent.some(m=>m.t==='tile_request' && m.tile_id===farId)).toBe(false);
  socket.onmessage({data:JSON.stringify({t:'welcome',device_id:'test',server_time:Date.now(),research_time_s:240})});
  expect(socket.sent.some(m=>m.t==='tile_request' && m.tile_id===farId)).toBe(true);
  // Geometry updates reselect blocks without echoing a stale position back to the server.
  const before=socket.sent.filter(m=>m.t==='fix').length;
  socket.onmessage({data:JSON.stringify({t:'areas',areas:[]})});
  expect(socket.sent.filter(m=>m.t==='fix')).toHaveLength(before);
  store.disconnect();
});

test('accelerating within the same block requests farther blocks immediately', async () => {
  const {offset,tileIdAt}=await import('../shared/geo');
  store.connect();const socket=Socket.sockets.at(-1);
  socket.readyState=Socket.OPEN;socket.onopen();
  socket.onmessage({data:JSON.stringify({t:'welcome',device_id:'test',server_time:Date.now(),research_time_s:120})});
  const fix={lat:51,lng:6,heading:90,speed:1.4,acc:5,ts:Date.now()};
  store.handleFix(fix);
  const block=store.getState().tileId;
  const far=offset(fix,90,1000),farId=tileIdAt(far.lat,far.lng);
  expect(socket.sent.some(m=>m.t==='tile_request' && m.tile_id===farId)).toBe(false);
  store.handleFix({...fix,speed:7,ts:fix.ts+2000});
  expect(store.getState().tileId).toBe(block);
  expect(socket.sent.some(m=>m.t==='tile_request' && m.tile_id===farId)).toBe(true);
  store.disconnect();
});

test('updated phones replace a bounded plan on turns and refill it when a guide finishes', () => {
  store.connect(); const socket=Socket.sockets.at(-1);
  socket.readyState=Socket.OPEN;socket.onopen();
  socket.onmessage({data:JSON.stringify({t:'welcome',device_id:'test',server_time:Date.now(),tile_plan:true})});
  socket.onmessage({data:JSON.stringify({t:'areas',areas:[]})});
  socket.sent=[];
  const fix={lat:52,lng:7,heading:90,speed:7,acc:5,ts:Date.now()};
  store.handleFix(fix);
  const first=socket.sent.filter(m=>m.t==='tile_plan').at(-1).tile_ids;
  expect(first).toHaveLength(3);expect(first[0]).toBe(store.getState().tileId);
  store.handleFix({...fix,heading:270,ts:fix.ts+2000});
  const second=socket.sent.filter(m=>m.t==='tile_plan').at(-1).tile_ids;
  expect(second).toHaveLength(3);expect(second[0]).toBe(first[0]);expect(second.slice(1)).not.toEqual(first.slice(1));
  expect(socket.sent.filter(m=>m.t==='tile_request')).toHaveLength(0);
  const done=second[1];
  socket.onmessage({data:JSON.stringify({t:'tile_ready',tile_id:done,guide:{...guide('apple'),tile_id:done}})});
  const third=socket.sent.filter(m=>m.t==='tile_plan').at(-1).tile_ids;
  expect(third).not.toContain(done);expect(third).toHaveLength(3);
  store.disconnect();
});

test('a failed bounded-plan request can retry without waiting for a turn or reconnect',()=>{
  store.connect();const socket=Socket.sockets.at(-1);socket.readyState=Socket.OPEN;socket.onopen();
  socket.onmessage({data:JSON.stringify({t:'welcome',device_id:'test',server_time:Date.now(),tile_plan:true})});
  socket.onmessage({data:JSON.stringify({t:'areas',areas:[]})});
  const id=store.getState().tileId;
  let retry;const original=globalThis.setTimeout;
  globalThis.setTimeout=(callback,ms,...args)=>{
    if(ms===30_000){retry=callback;return original(()=>{},0);}
    return original(callback,ms,...args);
  };
  try{socket.onmessage({data:JSON.stringify({t:'tile_status',tile_id:id,state:'failed',detail:'busy'})});}
  finally{globalThis.setTimeout=original;}
  const before=socket.sent.filter(m=>m.t==='tile_plan').length;
  expect(retry).toBeDefined();retry();
  expect(socket.sent.filter(m=>m.t==='tile_plan').length).toBe(before+1);
  store.disconnect();
});

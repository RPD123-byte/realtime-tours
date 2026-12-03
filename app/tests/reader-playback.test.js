import { expect, mock, test } from "bun:test";
import { createTestAudioOutput, withMutedOutput } from "./audio-helpers";
globalThis.__DEV__ = false;
const events = [], synthesized = [];
mock.module("../modules/tailscale-dns", () => ({ resolveTailscaleHost: async () => null }));
mock.module("../src/lib/diagnostics", () => ({ recordDiagnostic: (event, data) => events.push({ event, data }), startDiagnostics() {} }));
mock.module("expo-constants", () => ({ default: { expoConfig: { extra: { serverUrl: "ws://test/ws" } } }, ExecutionEnvironment: { StoreClient: "storeClient" } }));
mock.module("react", () => ({ useSyncExternalStore: (_subscribe, get) => get() }));
mock.module("react-native", () => ({ AppState: { currentState: "background" } }));
mock.module("../src/lib/location", () => ({ getCompassHeading: () => null }));
const settings = new Map();
mock.module("../src/lib/cache", () => ({ cacheGuide() {}, cachedGuides: () => [], deviceId: () => "playback-test", getSetting: (k) => settings.get(k) ?? null, setSetting: (k, v) => { if (v == null) settings.delete(k); else settings.set(k, v); } }));
mock.module("react-native-audio-api", () => ({ AudioContext: class {
}, AudioManager: { setSystemOptions() {} } }));
globalThis.fetch = async (_url, init) => {
  const { texts } = JSON.parse(init.body);
  const speech = texts.map((text) => ({
    text,
    duration: 0.04,
    skip: 0,
    words: [{ offset: 0, start: 0 }],
    mp3: btoa(`mp3:${text}`),
  }));
  return { ok: true, status: 200, json: async () => ({ speech }) };
};

class Socket {
  static OPEN = 1;
  static CONNECTING = 0;
  static current;
  readyState = 1;
  onopen;
  onmessage;
  onclose;
  constructor(_url) {
    Socket.current = this;
  }
  send(_msg) {}
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}
globalThis.WebSocket = Socket;
const voice = await import("../src/lib/voice"), narrator = await import("../src/lib/narrator"), store = await import("../src/lib/store");
const { tileIdAt } = await import("../shared/geo");
await voice.loadVoice(withMutedOutput(() => {
  const base = createTestAudioOutput();
  const origDecode = base.decodeAudioData;
  base.decodeAudioData = async (bytes, sr) => {
    synthesized.push(new TextDecoder().decode(bytes).replace(/^mp3:/, ""));
    return origDecode(bytes, sr);
  };
  return base;
}));
async function until(fn) {
  const end = Date.now() + 2000;
  while (!fn()) {
    if (Date.now() > end)
      throw new Error("playback did not complete");
    await Bun.sleep(10);
  }
}
let scenario = 0;
async function setup() {
  narrator.clearQueue();
  store.disconnect();
  events.length = 0;
  synthesized.length = 0;
  Socket.current = undefined;
  const fix = { lat: 48.86 + scenario++ * 0.01, lng: 2.35, acc: 5, heading: 90, speed: 1.4, ts: Date.now() };
  store.connect();
  await until(() => Socket.current);
  Socket.current.onopen?.();
  store.handleFix(fix);
  const id = tileIdAt(fix.lat, fix.lng);
  const guide = { content_version: 9, tile_id: id, draft: true, places: [], blocks: [], theme: { accent: "#000", highlight: "#fff" }, summary: "", tile_narration: "" };
  const render = () => {
    const s = store.getState();
    narrator.narrateFor(s.fix, s.tileId ? s.tiles[s.tileId]?.guide : undefined);
  };
  const send = (m) => {
    Socket.current.onmessage?.({ data: JSON.stringify(m) });
    render();
  };
  const complete = () => events.filter((e) => e.event === "playback.complete").map((e) => e.data.key);
  send({ t: "tile_ready", tile_id: id, guide });
  return { id, guide, send, render, complete };
}
// The reader's controls on the real narrator: seeking (drag the Sprinter), holding him, and the story history swipe.
const story = [
  { text: "The first part opens the block. It has a second sentence. And a third one here." },
  { text: "The second part goes on. It ends with this sentence." },
];
const said = () => synthesized.join(" ");

test("a finished story replays from its start when the Sprinter is tapped", async () => {
  const { id, guide, send, complete } = await setup();
  send({ t: "tile_ready", tile_id: id, guide: { ...guide, draft: false, story } });
  await until(() => complete().length === 2);
  expect(narrator.useNarrator().now).toBeNull();
  synthesized.length = 0;
  narrator.replayStory();
  await until(() => complete().length === 4);
  expect(said()).toBe(story.map((p) => p.text).join(" "));
  store.disconnect();
});

test("a drag let go while paused stands on that sentence; play continues from there, then the later parts", async () => {
  const { id, guide, send, complete } = await setup();
  send({ t: "tile_ready", tile_id: id, guide: { ...guide, draft: false, story } });
  await until(() => complete().length === 2);
  synthesized.length = 0;
  narrator.seekTo({ part: 0, sentence: 2 }, false);
  const n = narrator.useNarrator();
  expect(n.paused).toBe(true);
  expect(n.pos).toEqual({ part: 0, sentence: 2, frac: 0 });
  expect(synthesized).toEqual([]); // nothing said while it stands there
  await narrator.togglePause();
  await until(() => complete().length === 4);
  expect(said()).toBe("And a third one here. " + story[1].text);
  store.disconnect();
});

test("dragging Lantern back from a finished story plays immediately from where she lands", async () => {
  const { id, guide, send, complete } = await setup();
  send({ t: "tile_ready", tile_id: id, guide: { ...guide, draft: false, story } });
  await until(() => complete().length === 2);
  expect(narrator.useNarrator().now).toBeNull();
  synthesized.length = 0;
  narrator.scrubBegin();
  narrator.scrubCommit({ part: 0, sentence: 1 });
  expect(narrator.useNarrator().paused).toBe(false);
  await until(() => complete().length === 4);
  expect(said()).toBe("It has a second sentence. And a third one here. " + story[1].text);
  store.disconnect();
});

test("seeking into a later part skips the earlier ones and the position follows the voice", async () => {
  const { id, guide, send, complete } = await setup();
  send({ t: "tile_ready", tile_id: id, guide: { ...guide, draft: false, story } });
  await until(() => complete().length === 2);
  synthesized.length = 0;
  narrator.seekTo({ part: 1, sentence: 1 }, true);
  await until(() => complete().length === 3);
  expect(said()).toBe("It ends with this sentence.");
  expect(narrator.useNarrator().last.key).toBe(`story:${id}:1`);
  store.disconnect();
});

test("holding the Sprinter without dragging never toggles: let go and it carries on as it was", async () => {
  const { id, guide, send, complete } = await setup();
  send({ t: "tile_ready", tile_id: id, guide: { ...guide, draft: false, story } });
  await until(() => complete().length === 2);
  narrator.seekTo({ part: 0, sentence: 0 }, false);
  narrator.scrubBegin();
  expect(narrator.useNarrator().scrubbing).toBe(true);
  narrator.scrubCancel();
  const n = narrator.useNarrator();
  expect(n.scrubbing).toBe(false);
  expect(n.paused).toBe(true); // still paused, still where it was
  expect(n.pos).toEqual({ part: 0, sentence: 0, frac: 0 });
  store.disconnect();
});

test("swiping back plays the story heard before from its start, even after walking away; forward comes back", async () => {
  const { id, guide, send, complete } = await setup();
  send({ t: "tile_ready", tile_id: id, guide: { ...guide, draft: false, story } });
  await until(() => complete().length === 2);
  // walk on into another block with its own story
  const fix = { ...store.getState().fix, lat: store.getState().fix.lat + 0.004 };
  store.handleFix(fix);
  const nextId = tileIdAt(fix.lat, fix.lng);
  const next = [{ text: "The next block has its own story." }];
  send({ t: "tile_ready", tile_id: nextId, guide: { ...guide, tile_id: nextId, summary: "next", draft: false, story: next } });
  await until(() => complete().length === 3);
  let n = narrator.useNarrator();
  expect(n.history.map((h) => h.id)).toEqual([`story:${id}`, `story:${nextId}`]);
  expect(n.histAt).toBe(1);
  expect(narrator.historyStory(-1).parts).toEqual(story.map((p) => p.text));
  expect(narrator.historyStory(1)).toBeNull(); // nothing after the newest
  synthesized.length = 0;
  expect(narrator.goHistory(-1)).toBe(true);
  await until(() => complete().length === 5);
  expect(said()).toBe(story.map((p) => p.text).join(" ")); // the whole of it, though you've walked away from it
  n = narrator.useNarrator();
  expect(n.histAt).toBe(0);
  expect(narrator.goHistory(-1)).toBe(false); // the oldest: nothing before it
  synthesized.length = 0;
  expect(narrator.goHistory(1)).toBe(true);
  await until(() => complete().length === 6);
  expect(said()).toBe(next[0].text);
  expect(narrator.useNarrator().histAt).toBe(1);
  store.disconnect();
});

test("a story you swiped back to is finished even if you walk into a new block meanwhile; that block's story follows", async () => {
  const { id, guide, send, complete } = await setup();
  send({ t: "tile_ready", tile_id: id, guide: { ...guide, draft: false, story } });
  await until(() => complete().length === 2);
  let fix = { ...store.getState().fix, lat: store.getState().fix.lat + 0.004 };
  store.handleFix(fix);
  const secondId = tileIdAt(fix.lat, fix.lng);
  send({ t: "tile_ready", tile_id: secondId, guide: { ...guide, tile_id: secondId, summary: "second", draft: false, story: [{ text: "The second block's story." }] } });
  await until(() => complete().length === 3);
  // hold the voice on the first part of the old story while you walk on
  await narrator.togglePause();
  expect(narrator.goHistory(-1)).toBe(true);
  await narrator.togglePause();
  synthesized.length = 0;
  narrator.seekTo({ part: 0, sentence: 0 }, false);
  fix = { ...fix, lat: fix.lat + 0.004 };
  store.handleFix(fix);
  const thirdId = tileIdAt(fix.lat, fix.lng);
  const third = [{ text: "A third block has a story too." }];
  send({ t: "tile_ready", tile_id: thirdId, guide: { ...guide, tile_id: thirdId, summary: "third", draft: false, story: third } });
  await narrator.togglePause();
  await until(() => synthesized.join(" ").includes(third[0].text));
  expect(said()).toBe([...story.map((p) => p.text), third[0].text].join(" "));
  store.disconnect();
});

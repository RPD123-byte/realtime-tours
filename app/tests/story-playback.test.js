import { expect, mock, test } from "bun:test";
import { createTestAudioOutput, withMutedOutput } from "./audio-helpers";
globalThis.__DEV__ = false;
const events = [], synthesized = [];
mock.module("../modules/tailscale-dns", () => ({ resolveTailscaleHost: async () => null }));
mock.module("../src/lib/diagnostics", () => ({ recordDiagnostic: (event, data) => events.push({ event, data }), startDiagnostics() {} }));
mock.module("expo-constants", () => ({ default: { expoConfig: { extra: { serverUrl: "ws://test/ws", placeProvider: "apple" } } }, ExecutionEnvironment: { StoreClient: "storeClient" } }));
mock.module("react", () => ({ useSyncExternalStore: (_subscribe, get) => get() }));
mock.module("react-native", () => ({ AppState: { currentState: "background" } }));
mock.module("expo-audio", () => ({ setAudioModeAsync: async () => {} }));
const systemSpeech = mock(() => {
  throw new Error("expected Kokoro");
});
mock.module("expo-speech", () => ({ speak: systemSpeech, stop: async () => {}, pause: async () => {}, resume: async () => {}, getAvailableVoicesAsync: async () => [] }));
mock.module("../src/lib/location", () => ({ getCompassHeading: () => null }));
const settings = new Map();
mock.module("../src/lib/cache", () => ({ cacheGuide() {}, cachedGuides: () => [], deviceId: () => "playback-test", getSetting: (k) => settings.get(k) ?? null, setSetting: (k, v) => { if (v == null) settings.delete(k); else settings.set(k, v); } }));
mock.module("react-native-executorch", () => ({
  models: { textToSpeech: { KOKORO: { EN_US: { XNNPACK_FP32: {} } } } },
  download: async () => ({}),
  setTelemetryEnabled() {},
  createKokoroTextToSpeech: async () => ({ synthesizeStop() {}, async* synthesize(text) {
    synthesized.push(text);
    yield { audio: new Float32Array(960), sampleRate: 24000, duration: 0.04, chunkIndex: 0, words: [{ start: 0, offset: 0 }] };
  } })
}));
mock.module("react-native-audio-api", () => ({ AudioContext: class {
}, AudioManager: { setSystemOptions() {} } }));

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
await voice.loadVoice(withMutedOutput(createTestAudioOutput));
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
  const guide = { content_version: 9, place_source: "apple", tile_id: id, draft: true, places: [], blocks: [], theme: { accent: "#000", highlight: "#fff" }, summary: "", tile_narration: "" };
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
const parts = [{ text: "This opening introduces the history of this block." }, { text: "The researched continuation explains how the workshops developed." }, { text: "The final story segment describes the surviving courtyard." }];
test("Kokoro resumes after the opening ends and reads every late continuation exactly once", async () => {
  const { id, guide, send, render, complete } = await setup();
  send({ t: "story_part", tile_id: id, index: 0, part: parts[0] });
  await until(() => complete().length === 1);
  expect(narrator.useNarrator().now).toBeNull();
  render();
  render();
  expect(synthesized).toEqual([parts[0].text]);
  send({ t: "story_part", tile_id: id, index: 1, part: parts[1] });
  send({ t: "story_part", tile_id: id, index: 2, part: parts[2] });
  send({ t: "tile_ready", tile_id: id, guide: { ...guide, draft: false, story: parts } });
  send({ t: "tile_ready", tile_id: id, guide: { ...guide, draft: false, story: parts } });
  await until(() => complete().length === 3);
  expect(synthesized).toEqual(parts.map((p) => p.text));
  expect(complete()).toEqual(parts.map((_, i) => `story:${id}:${i}`));
  expect(narrator.useNarrator().queue).toEqual([]);
  expect(systemSpeech).not.toHaveBeenCalled();
  store.disconnect();
});
test("a full guide appends the entire continuation while its streamed opening is playing", async () => {
  const { id, guide, send, complete } = await setup();
  send({ t: "story_part", tile_id: id, index: 0, part: parts[0] });
  send({ t: "tile_ready", tile_id: id, guide: { ...guide, draft: false, story: parts } });
  await until(() => complete().length === 3);
  expect(synthesized).toEqual(parts.map((p) => p.text));
  store.disconnect();
});
test("entering a new block discards the previous queued remainder but lets its current part finish", async () => {
  const { id, guide, send, complete } = await setup();
  send({ t: "tile_ready", tile_id: id, guide: { ...guide, draft: false, story: parts } });
  const fix = { ...store.getState().fix, lat: 49 };
  store.handleFix(fix);
  const nextId = tileIdAt(fix.lat, fix.lng);
  send({ t: "tile_ready", tile_id: nextId, guide: { ...guide, tile_id: nextId, draft: false, story: [{ text: "This is the next block story." }] } });
  await until(() => complete().length === 2);
  expect(synthesized).toEqual([parts[0].text, "This is the next block story."]);
  store.disconnect();
});

import { expect, mock, test } from "bun:test";
import { createTestAudioOutput, withMutedOutput } from "./audio-helpers";

globalThis.__DEV__ = false;
mock.module("../modules/tailscale-dns", () => ({ resolveTailscaleHost: async () => null }));
mock.module("../src/lib/diagnostics", () => ({ recordDiagnostic() {} }));
mock.module("expo-constants", () => ({ default: {}, ExecutionEnvironment: { StoreClient: "storeClient" } }));
mock.module("react", () => ({ useSyncExternalStore: (_s, g) => g() }));
mock.module("../src/lib/cache", () => ({ getSetting: () => null, setSetting() {} }));

const decoded = [];
let lastBase = null;
const baseFactory = () => {
  const base = createTestAudioOutput();
  const origDecode = base.decodeAudioData;
  base.decodeAudioData = async (bytes, sampleRate) => {
    decoded.push(new TextDecoder().decode(bytes));
    return origDecode(bytes, sampleRate);
  };
  lastBase = base;
  return base;
};

globalThis.fetch = async (_url, init) => {
  const { texts } = JSON.parse(init.body);
  const speech = texts.map((text) => ({
    text,
    duration: 0.05,
    skip: 0,
    words: [...text.matchAll(/\S+/g)].map((m, i) => ({ offset: m.index, start: i * 0.01 })),
    mp3: btoa(`mp3:${text}`),
  }));
  return { ok: true, status: 200, json: async () => ({ speech }) };
};

const voice = await import("../src/lib/voice");

test("withMutedOutput runs the real voice decode + playback pipeline through a 0-gain sink", async () => {
  await voice.loadVoice(withMutedOutput(baseFactory));
  expect(voice.voiceStatus().state).toBe("ready");

  // Destination only has the 0-gain node connected to it—never a raw BufferSource.
  expect(lastBase.sink.connected).toHaveLength(1);
  const gainNode = lastBase.sink.connected[0];
  expect(gainNode.gain.value).toBe(0);

  const words = await new Promise((done) => {
    const seen = [];
    voice.speakKokoro("Hello muted world.", {
      onWord: (at) => seen.push(at),
      onDone: () => done(seen),
    });
  });

  // Real fetch, real decodeAudioData, real BufferSource connected to the 0-gain node, real word timings.
  expect(decoded).toEqual(["mp3:Hello muted world."]);
  expect(gainNode.connected).toHaveLength(1);
  expect(lastBase.sink.connected).toHaveLength(1);
  expect(words).toEqual([0, 6, 12]);
});

test("retrying loadVoice() without arguments preserves the previously configured muted factory", async () => {
  let failOnce = true;
  const flakyFactory = () => {
    if (failOnce) { failOnce = false; throw new Error("audio session busy"); }
    return baseFactory();
  };
  // Force reload via a fresh module instance query so status starts at "off"
  const freshVoice = await import("../src/lib/voice?retry-test");
  await freshVoice.loadVoice(withMutedOutput(flakyFactory));
  expect(freshVoice.voiceStatus().state).toBe("failed");

  await freshVoice.loadVoice();
  expect(freshVoice.voiceStatus().state).toBe("ready");
  expect(lastBase.sink.connected).toHaveLength(1);
  expect(lastBase.sink.connected[0].gain.value).toBe(0);
});

import { expect, mock, test } from 'bun:test';
globalThis.__DEV__ = false;
const events = [], synthesized = [];
const settings = new Map();
mock.module('../src/lib/cache', () => ({ getSetting: (k) => settings.get(k) ?? null, setSetting: (k, v) => { if (v == null) settings.delete(k); else settings.set(k, v); } }));
mock.module('../src/lib/diagnostics', () => ({ recordDiagnostic: (event, data) => events.push({ event, data }) }));
mock.module('expo-constants', () => ({ default: {}, ExecutionEnvironment: { StoreClient: 'storeClient' } }));
mock.module('react', () => ({ useSyncExternalStore: (_subscribe, get) => get() }));
mock.module('react-native', () => ({ AppState: { currentState: 'background' } }));
mock.module('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
const systemSpeech = mock(() => {});
mock.module('expo-speech', () => ({ speak: systemSpeech, stop: async () => {}, getAvailableVoicesAsync: async () => [] }));
mock.module('../src/lib/location', () => ({ getCompassHeading: () => null }));
let finishDownload, failDownload;
mock.module('react-native-executorch', () => ({
  models: { textToSpeech: { KOKORO: { EN_US: { XNNPACK_FP32: {} } } } },
  download: () => new Promise((resolve, reject) => { finishDownload = resolve; failDownload = reject; }),
  setTelemetryEnabled() {},
  createKokoroTextToSpeech: async () => ({ synthesizeStop() {}, async* synthesize(text) {
    synthesized.push(text);
    yield { audio: new Float32Array(960), sampleRate: 24000, duration: 0.04, chunkIndex: 0, words: [] };
  } }),
}));
mock.module('react-native-audio-api', () => ({ AudioContext: class {}, AudioManager: { setSystemOptions() {} } }));
const voice = await import('../src/lib/voice');
const narrator = await import('../src/lib/narrator');
const place = id => ({ id, name: id, category: 'landmark', narration: `The story of ${id}.`, lat: 48, lng: 2 });
const tick = () => Bun.sleep(20);
// direction clips are made silently once the voice is ready; only stories count here
const stories = () => synthesized.filter((t) => !t.startsWith("That's "));
test('slow startup and failed downloads never use system speech; retry plays only the current story', async () => {
  // Compress the old 15-second fallback timer into this deterministic reproduction.
  const originalTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => originalTimeout(fn, ms === 15000 ? 1 : ms, ...args);
  try {
    await narrator.initNarrator();
    narrator.playPlace(place('cancelled'));
    await tick();
    expect(systemSpeech).not.toHaveBeenCalled();
    expect(synthesized).toEqual([]);
    expect(events.filter(e => e.event === 'playback.start')).toEqual([]);
    narrator.clearQueue();
    expect(narrator.useNarrator().now).toBeNull();
    narrator.playPlace(place('current'));
    await narrator.togglePause();
    expect(narrator.useNarrator().paused).toBe(true);
    failDownload(new Error('download unavailable'));
    await tick();
    expect(voice.voiceStatus().state).toBe('failed');
    expect(systemSpeech).not.toHaveBeenCalled();
    const retry = voice.loadVoice(true);
    finishDownload({});
    await retry;
    await tick();
    expect(stories()).toEqual([]);
    await narrator.togglePause();
    await tick();
    expect(stories()).toEqual(['The story of current.']);
    expect(narrator.useNarrator().voiceName).toBe(voice.VOICE_LABEL);
    narrator.clearQueue();
  } finally { globalThis.setTimeout = originalTimeout; }
});

import { expect, mock, test } from 'bun:test';
// Where the narration's audio comes from: the Mac first (rendered there, sent as MP3 with word times), the phone's own
// Kokoro only for what the Mac can't send, and never the system voice. The native audio parts are doubles.
globalThis.__DEV__ = false;
const events = [], synthesized = [], decoded = [], copied = [];
const settings = new Map();
mock.module('../modules/tailscale-dns', () => ({ resolveTailscaleHost: async () => null }));
mock.module('../src/lib/cache', () => ({ getSetting: (k) => settings.get(k) ?? null, setSetting: (k, v) => { if (v == null) settings.delete(k); else settings.set(k, v); } }));
mock.module('../src/lib/diagnostics', () => ({ recordDiagnostic: (event, data) => events.push({ event, data }) }));
mock.module('expo-constants', () => ({ default: {}, ExecutionEnvironment: { StoreClient: 'storeClient' } }));
mock.module('react', () => ({ useSyncExternalStore: (_subscribe, get) => get() }));
mock.module('react-native', () => ({ AppState: { currentState: 'background' } }));
mock.module('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
const systemSpeech = mock(() => {});
mock.module('expo-speech', () => ({ speak: systemSpeech, stop: async () => {}, getAvailableVoicesAsync: async () => [] }));
mock.module('../src/lib/location', () => ({ getCompassHeading: () => null }));
let downloads = 0;
mock.module('react-native-executorch', () => ({
  models: { textToSpeech: { KOKORO: { EN_US: { XNNPACK_FP32: {} } } } },
  download: async () => { downloads++; return {}; },
  setTelemetryEnabled() {},
  createKokoroTextToSpeech: async () => ({ synthesizeStop() {}, async* synthesize(text) {
    synthesized.push(text);
    const words = [...text.matchAll(/\S+/g)].map((m, i) => ({ offset: m.index, start: i * 0.02 }));
    yield { audio: new Float32Array(10), sampleRate: 24000, duration: words.length * 0.02, chunkIndex: 0, words };
  } }),
}));
class FakeContext {
  constructor() { this.t0 = performance.now(); this.state = 'running'; this.destination = {}; }
  get currentTime() { return (performance.now() - this.t0) / 1000; }
  async suspend() { this.state = 'suspended'; } async resume() { this.state = 'running'; } async close() { this.state = 'closed'; }
  createBuffer(_ch, n) { return { length: n, copyToChannel(data) { copied.push(data); } }; }
  createBufferSource() { return { playbackRate: { value: 1 }, connect() {}, start() {}, stop() {}, onended: null }; }
}
mock.module('react-native-audio-api', () => ({
  AudioContext: FakeContext,
  AudioManager: { setSystemOptions() {}, observeAudioInterruptions() {}, addSystemEventListener: () => ({ remove() {} }), setAudioSessionActivity: async () => {} },
  // what the phone's decoder gives for an MP3: the encoder's lead-in first, then the speech
  decodeAudioData: async (bytes) => {
    decoded.push(new TextDecoder().decode(bytes));
    const data = new Float32Array(1681 + 2400 + 300);
    data[1681] = 7; // the speech's first sample
    return { length: data.length, getChannelData: () => data };
  },
}));
// The Mac: has every sentence unless told otherwise, or can't be reached at all.
const requests = [];
let reachable = true, missing = new Set();
globalThis.fetch = async (url, init) => {
  const body = JSON.parse(init.body);
  requests.push({ url, texts: body.texts, voice: body.voice });
  if (!reachable) throw new TypeError('Network request failed');
  const speech = body.texts.filter((t) => !missing.has(t)).map((text) => {
    const words = [...text.matchAll(/\S+/g)].map((m, i) => ({ offset: m.index, start: i * 0.02 }));
    return { text, duration: 0.1, skip: 1681, words, mp3: btoa(`mp3:${text}`) };
  });
  return { ok: true, status: 200, json: async () => ({ speech }) };
};

const voice = await import('../src/lib/voice');
const { SPEECH_VOICE } = await import('../shared/speech');
await voice.loadVoice();
const say = (text) => new Promise((done) => { const words = []; voice.speakKokoro(text, { onWord: (at) => words.push(at), onDone: () => done(words) }); });

test('the voice is ready without loading a model; a sentence comes from the Mac, its lead-in cut off, never the system voice', async () => {
  expect(voice.voiceStatus().state).toBe('ready');
  expect(downloads).toBe(0);
  const text = 'The tower is old. It has a ramp inside.';
  const words = await say(text);
  expect(requests.at(-1).texts).toEqual(['The tower is old.', 'It has a ramp inside.']); // one request for both
  expect(requests.at(-1).voice).toBe(SPEECH_VOICE);
  expect(decoded).toEqual(['mp3:The tower is old.', 'mp3:It has a ramp inside.']);
  expect(copied.at(-1).length).toBe(2400); // 0.1 s at 24 kHz
  expect(copied.at(-1)[0]).toBe(7); // starts at the speech, not at the decoder's lead-in
  expect(words).toEqual([...text.matchAll(/\S+/g)].map((m) => m.index)); // word offsets are in the whole text
  expect(synthesized).toEqual([]);
  expect(downloads).toBe(0);
  expect(systemSpeech).not.toHaveBeenCalled();
  expect(voice.madeSpeech()).toContain('It has a ramp inside.');
});

test('a sentence already held is played without asking again', async () => {
  const before = requests.length;
  await say('The tower is old.');
  expect(requests.length).toBe(before);
});

test('a sentence the Mac does not send is said by the phone; the rest still come from the Mac', async () => {
  missing = new Set(['Then it burned.']);
  const text = 'A fire came. Then it burned. It was rebuilt.';
  const words = await say(text);
  expect(synthesized).toEqual(['Then it burned.']);
  expect(downloads).toBe(1);
  expect(decoded.slice(-2)).toEqual(['mp3:A fire came.', 'mp3:It was rebuilt.']);
  expect(words).toEqual([...text.matchAll(/\S+/g)].map((m) => m.index)); // the phone's and the Mac's alike
  missing = new Set();
});

test('the Mac out of reach: the phone says it all, and does not wait on the Mac for every sentence', async () => {
  reachable = false;
  synthesized.length = 0;
  await say('First one here. Second one here.');
  expect(synthesized).toEqual(['First one here. Second one here.']); // one synthesis, as before the Mac said it
  const asked = requests.length;
  await say('And a third.');
  expect(requests.length).toBe(asked); // it's tried again later, not for each sentence
  expect(events.some((e) => e.event === 'voice.server_failed')).toBe(true);
  expect(systemSpeech).not.toHaveBeenCalled();
  reachable = true;
});

import { expect, mock, test } from 'bun:test';
// iOS ended the app while it was paused in block A (24 Nov: the relaunch started the story again). This is a fresh
// process: only the saved pause carries over. Doubles for the voice, storage and platform; not iPhone proof.
globalThis.__DEV__ = false;
mock.module('expo-constants', () => ({ default: { expoConfig: { extra: {} } }, ExecutionEnvironment: { StoreClient: 'storeClient' } }));
mock.module('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
mock.module('expo-speech', () => ({ speak() {}, stop: async () => {}, getAvailableVoicesAsync: async () => [] }));
mock.module('react-native', () => ({ Platform: { OS: 'ios' }, AppState: { currentState: 'active' } }));
mock.module('react', () => ({ useSyncExternalStore: (_s, get) => get() }));
mock.module('../src/lib/location', () => ({ getCompassHeading: () => null }));
mock.module('../src/lib/diagnostics', () => ({ recordDiagnostic() {} }));
const { A_ID, AREA_A, AREA_B, inA, fixAt, guideFor } = await import('./pause-fixtures.js');
const guideA = guideFor(AREA_A, inA, 'A quiet block of tenements around a courtyard.');
// what the previous run saved when you paused
const settings = new Map([['user_pause', JSON.stringify({ area: A_ID, summary: guideA.summary, lat: inA.lat, lng: inA.lng, at: Date.now() - 600_000 })]]);
mock.module('../src/lib/cache', () => ({ getSetting: (k) => settings.get(k) ?? null, setSetting: (k, v) => { if (v == null) settings.delete(k); else settings.set(k, v); } }));
const spoken = [];
mock.module('../src/lib/voice', () => ({
  VOICE_LABEL: 'Kokoro', voiceStatus: () => ({ state: 'ready', progress: 1 }), onVoiceStatus: () => () => {}, loadVoice: async () => {},
  stopKokoro() {}, pauseKokoro: async () => true, resumeKokoro: async () => {}, checkVoice: async () => {}, onVoiceLost: () => () => {},
  setKokoroRate() {}, prefetchSpeech() {}, speakKokoro: (text) => { spoken.push(text); return true; },
}));
const { registerAreas } = await import('../shared/areas');
registerAreas([AREA_A, AREA_B]);
const narrator = await import('../src/lib/narrator');

test('relaunched by iOS on the same block: nothing plays by itself; the story waits, paused, until you press play', async () => {
  await narrator.initNarrator();
  narrator.narrateFor(fixAt(inA), guideA);
  narrator.narrateFor(fixAt(inA), { ...guideA, tile_id: '3150:26188', area: undefined, summary: 'A research grid cell.' }); // the grid cell it came back on
  await new Promise((r) => setTimeout(r, 0));
  expect(spoken).toEqual([]);
  expect(narrator.useNarrator().paused).toBe(true);
  expect(narrator.useNarrator().now?.tileId).toBe(A_ID); // shown, ready to play
  await narrator.togglePause(); // you press play
  expect(narrator.useNarrator().paused).toBe(false);
  expect(spoken.length).toBe(1);
  expect(settings.has('user_pause')).toBe(false);
});

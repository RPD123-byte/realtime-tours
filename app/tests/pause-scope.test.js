import { expect, mock, test } from 'bun:test';
// A pause you made holds for the block: the real narrator, with the voice, storage and platform as doubles. These
// show the narrator's decisions, not what a real iPhone does (iOS ending the app is simulated in pause-relaunch.test).
globalThis.__DEV__ = false;
mock.module('expo-constants', () => ({ default: { expoConfig: { extra: {} } }, ExecutionEnvironment: { StoreClient: 'storeClient' } }));
mock.module('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
mock.module('expo-speech', () => ({ speak() {}, stop: async () => {}, getAvailableVoicesAsync: async () => [] }));
mock.module('react-native', () => ({ Platform: { OS: 'ios' }, AppState: { currentState: 'active' } }));
mock.module('react', () => ({ useSyncExternalStore: (_s, get) => get() }));
mock.module('../src/lib/location', () => ({ getCompassHeading: () => null }));
mock.module('../src/lib/diagnostics', () => ({ recordDiagnostic: (event, data) => events.push({ event, data }) }));
const events = [];
const settings = new Map();
mock.module('../src/lib/cache', () => ({ getSetting: (k) => settings.get(k) ?? null, setSetting: (k, v) => { if (v == null) settings.delete(k); else settings.set(k, v); } }));
const spoken = [];
const pause = mock(async () => true), resume = mock(async () => {}), stop = mock(() => {});
let lost = null;
mock.module('../src/lib/voice', () => ({
  VOICE_LABEL: 'Kokoro', voiceStatus: () => ({ state: 'ready', progress: 1 }), onVoiceStatus: () => () => {}, loadVoice: async () => {},
  stopKokoro: stop, pauseKokoro: pause, resumeKokoro: resume, checkVoice: async () => {}, onVoiceLost: (f) => { lost = f; return () => {}; },
  setKokoroRate() {}, prefetchSpeech() {},
  speakKokoro: (text, o) => { spoken.push(text); return true; }, // stays "playing": no word or end reports unless a test sends them
}));
const { registerAreas } = await import('../shared/areas');
const { B_ID, AREA_A, AREA_B, inA, inB, fixAt, guideFor } = await import('./pause-fixtures.js');
registerAreas([AREA_A, AREA_B]);
const narrator = await import('../src/lib/narrator');
await narrator.initNarrator();
const tick = () => new Promise((r) => setTimeout(r, 0));
const st = () => narrator.useNarrator();
const said = (needle) => spoken.filter((t) => t.includes(needle)).length;

const guideA = guideFor(AREA_A, inA, 'A quiet block of tenements around a courtyard.');
const guideB = guideFor(AREA_B, inB, 'The old station square and its clock tower.');

async function playingInA() {
  narrator.clearQueue();
  spoken.length = 0;
  narrator.narrateFor(fixAt(inA), guideA);
  await tick();
  // the first time, A's story starts on its own; later, a place in A is played from its sheet
  if (!st().line) narrator.playPlace(guideA.places[0]);
  await tick();
  expect(st().line).not.toBeNull();
  await narrator.togglePause();
  expect(st().paused).toBe(true);
}

test('paused in block A: app switch, lock, reconnect with the same or a newer guide, jitter, a grid cell and a repaired voice all stay silent and paused', async () => {
  await playingInA();
  const n = spoken.length, resumes = resume.mock.calls.length;
  for (const state of ['inactive', 'background', 'active', 'background', 'inactive', 'active']) narrator.appStateChanged(state); // switch, lock, unlock
  narrator.narrateFor(fixAt(inA), JSON.parse(JSON.stringify(guideA))); // the reconnect resends the guide
  narrator.narrateFor(fixAt(inA), { ...guideA, story: [...guideA.story, { text: 'A new part streamed in.' }] }); // a new story part
  narrator.narrateFor(fixAt({ lat: inA.lat, lng: 8.30805 }), guideA); // one fix just over the street
  narrator.narrateFor(fixAt(inA), guideA);
  narrator.narrateFor(fixAt(inB, { acc: 60 }), undefined); // in B, but too rough to tell
  narrator.narrateFor(fixAt(inB, { acc: 60 }), undefined);
  narrator.narrateFor(fixAt(inA), { ...guideA, tile_id: '3150:26188', area: undefined, summary: 'A research grid cell.' }); // a grid cell
  lost?.('audio clock stalled'); // the voice was repaired while paused
  await tick();
  expect(st().paused).toBe(true);
  expect(spoken.length).toBe(n);
  expect(resume.mock.calls.length).toBe(resumes);
});

test('walking into block B with another summary, confirmed by two precise fixes, starts B once; manual play still works in A', async () => {
  await playingInA();
  narrator.narrateFor(fixAt(inB), guideB);
  await tick();
  expect(st().paused).toBe(true); // one fix is not a confirmed crossing
  expect(said('Zentralstrasse part 1')).toBe(0);
  narrator.narrateFor(fixAt(inB), guideB);
  await tick();
  expect(st().paused).toBe(false);
  expect(st().now?.tileId).toBe(B_ID);
  expect(said('Zentralstrasse part 1')).toBe(1);
  for (let i = 0; i < 4; i++) narrator.narrateFor(fixAt(inB), JSON.parse(JSON.stringify(guideB))); // more fixes, resent guide
  narrator.appStateChanged('background'); narrator.appStateChanged('active');
  await tick();
  expect(said('Zentralstrasse part 1')).toBe(1); // exactly once
  // back in A: pause, then press play yourself
  narrator.narrateFor(fixAt(inA), guideA);
  narrator.narrateFor(fixAt(inA), guideA);
  await playingInA();
  const resumes = resume.mock.calls.length;
  await narrator.togglePause();
  expect(st().paused).toBe(false);
  expect(resume.mock.calls.length).toBe(resumes + 1);
});

test('a neighbouring block with the same summary does not lift the pause', async () => {
  await playingInA();
  const same = { ...guideB, summary: guideA.summary };
  for (let i = 0; i < 4; i++) narrator.narrateFor(fixAt(inB), same);
  await tick();
  expect(st().paused).toBe(true);
  expect(said('Zentralstrasse part 1')).toBe(0);
  narrator.clearQueue();
});

import { expect, mock, test } from 'bun:test';
// A block story's audio is asked of the Mac in one go when it starts: the part being told on its own, the rest of the
// story with it, so the phone's radio wakes once per story, not once per part. The voice is a double.
globalThis.__DEV__ = false;
mock.module('expo-constants', () => ({ default: { expoConfig: { extra: {} } }, ExecutionEnvironment: { StoreClient: 'storeClient' } }));
mock.module('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
mock.module('expo-speech', () => ({ speak() {}, stop: async () => {}, getAvailableVoicesAsync: async () => [] }));
mock.module('react-native', () => ({ Platform: { OS: 'ios' }, AppState: { currentState: 'active' } }));
mock.module('react', () => ({ useSyncExternalStore: (_s, get) => get() }));
mock.module('../src/lib/location', () => ({ getCompassHeading: () => null }));
mock.module('../src/lib/diagnostics', () => ({ recordDiagnostic() {} }));
mock.module('../src/lib/cache', () => ({ getSetting: () => null, setSetting() {} }));
const asked = [], spoken = [];
let finish = null;
mock.module('../src/lib/voice', () => ({
  VOICE_LABEL: 'Kokoro', voiceStatus: () => ({ state: 'ready', progress: 1 }), onVoiceStatus: () => () => {}, loadVoice: async () => {},
  stopKokoro() {}, pauseKokoro: async () => true, resumeKokoro: async () => {}, checkVoice: async () => {}, onVoiceLost: () => () => {},
  setKokoroRate() {}, prefetchSpeech: (texts) => { if (texts.length) asked.push(texts); },
  speakKokoro: (text, o) => { spoken.push(text); finish = o.onDone; return true; },
}));
const { registerAreas } = await import('../shared/areas');
const { AREA_A, inA, fixAt, guideFor } = await import('./pause-fixtures.js');
registerAreas([AREA_A]);
const narrator = await import('../src/lib/narrator');
await narrator.initNarrator();
const tick = () => new Promise((r) => setTimeout(r, 0));

test('the first part is asked for on its own, the rest of the story with it, the handoff in the words that will be said', async () => {
  const guide = guideFor(AREA_A, inA, 'A quiet block.', 3);
  guide.story[2].text = 'The courtyard was paved in 1890. There will be more action at The Round Tower.';
  asked.length = 0;
  narrator.narrateFor(fixAt(inA), guide);
  await tick();
  const stories = asked.filter((b) => !b.some((t) => t.startsWith("That's ")));
  expect(stories[0]).toEqual(['Morgartenstrasse part 1 is told here, with a sentence that runs on for a while.']);
  const rest = stories[1];
  expect(rest[0]).toBe('Morgartenstrasse part 2 is told here, with a sentence that runs on for a while.');
  expect(rest).toContain('The courtyard was paved in 1890.');
  const handoff = rest.filter((t) => t.includes('Round Tower'));
  expect(handoff.length).toBe(1); // one phrasing, not all twenty
  expect(handoff[0]).not.toContain('There will be more action');
  // the last part, when it comes, says exactly the handoff that was fetched
  for (let i = 0; i < 3 && !spoken.some((t) => t.includes('Round Tower')); i++) { finish?.(); await tick(); await tick(); }
  expect(spoken.join(' ')).toContain(handoff[0]);
});

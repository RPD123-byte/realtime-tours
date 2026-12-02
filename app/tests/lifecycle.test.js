import { expect, mock, setSystemTime, test } from 'bun:test';
// Leaving the app and coming back, with the real narrator and the real Kokoro voice module. Only the native parts are
// doubles: an AudioContext whose clock can stop the way iOS leaves it after the background or an interruption, and a
// Kokoro model that can hang. These tests show the recovery logic; they are not proof of what a real iPhone does.
globalThis.__DEV__ = false;
const events = [];
const settings = new Map();
mock.module('../modules/tailscale-dns', () => ({ resolveTailscaleHost: async () => null }));
mock.module('../src/lib/cache', () => ({ getSetting: (k) => settings.get(k) ?? null, setSetting: (k, v) => { if (v == null) settings.delete(k); else settings.set(k, v); } }));
mock.module('../src/lib/diagnostics', () => ({ recordDiagnostic: (event, data) => events.push({ event, data }) }));
mock.module('expo-constants', () => ({ default: {}, ExecutionEnvironment: { StoreClient: 'storeClient' } }));
mock.module('react', () => ({ useSyncExternalStore: (_subscribe, get) => get() }));
mock.module('react-native', () => ({ AppState: { currentState: 'background' } }));
mock.module('expo-audio', () => ({ setAudioModeAsync: async () => {} }));
mock.module('expo-speech', () => ({ speak() {}, stop: async () => {}, getAvailableVoicesAsync: async () => [] }));
mock.module('../src/lib/location', () => ({ getCompassHeading: () => null }));

const contexts = [];
// Its clock runs in real time while running, and stops when suspended, closed or "dead" (iOS stopped the engine, but
// the context still says "running").
class FakeContext {
  constructor() { this.t = 0; this.last = performance.now(); this._state = 'running'; this._dead = false; this.destination = {}; contexts.push(this); }
  tick() { const n = performance.now(); if (this._state === 'running' && !this._dead) this.t += (n - this.last) / 1000; this.last = n; }
  get currentTime() { this.tick(); return this.t; }
  get state() { return this._state; }
  set state(v) { this.tick(); this._state = v; }
  get dead() { return this._dead; }
  set dead(v) { this.tick(); this._dead = v; }
  async suspend() { if (this.state !== 'closed') this.state = 'suspended'; }
  async resume() { if (!this.dead && this.state !== 'closed') this.state = 'running'; }
  async close() { this.state = 'closed'; }
  createBuffer() { return { copyToChannel() {} }; }
  createBufferSource(options) {
    const src = { options, playbackRate: { value: 1 }, connect() {}, start(when, offset = 0) { src.when = when; src.offset = offset; }, stop() { src.stopped = true; }, onended: null };
    this.sources = [...(this.sources ?? []), src];
    return src;
  }
}
const ctx = () => contexts.at(-1);
const listeners = {};
const session = []; // every activation (true) and deactivation (false) of the iOS audio session, in order
mock.module('react-native-audio-api', () => ({
  AudioContext: FakeContext,
  decodeAudioData: async () => ({ length: 24000 * 10, getChannelData: () => new Float32Array(24000 * 10) }),
  AudioManager: { setSystemOptions() {}, observeAudioInterruptions() {}, addSystemEventListener: (name, cb) => { listeners[name] = cb; return { remove() {} }; },
    setAudioSessionActivity: async (on) => { session.push(on); } },
}));
const synthesized = [];
let hang = false;
let cutAfter = 0; // words before a synthesis is cut short
let synthDelay = 0; // seconds of work before each chunk, like Kokoro on the phone's CPU
mock.module('react-native-executorch', () => ({
  models: { textToSpeech: { KOKORO: { EN_US: { XNNPACK_FP32: {} } } } },
  download: async () => ({}), setTelemetryEnabled() {},
  createKokoroTextToSpeech: async () => ({ synthesizeStop() {}, async* synthesize(text) {
    synthesized.push(text);
    if (hang) await new Promise(() => {}); // a synthesis that never returns
    if (synthDelay) await Bun.sleep(synthDelay * 1000);
    const words = [...text.matchAll(/\S+/g)].map((m, i) => ({ offset: m.index, start: i * 0.3 }));
    if (cutAfter) { // two chunks planned; another synthesis's cleanup cuts this one after the first
      const first = words.slice(0, cutAfter), n = cutAfter; cutAfter = 0;
      yield { audio: new Float32Array(10), sampleRate: 24000, duration: n * 0.3, chunkIndex: 0, totalChunks: 2, words: first };
      return;
    }
    yield { audio: new Float32Array(10), sampleRate: 24000, duration: words.length * 0.3, chunkIndex: 0, words };
  } }),
}));

// The Mac sends audio only for the sentences in `macHas` (none, unless a test says so): everything else is said by the
// phone's own Kokoro, the fallback most of this file exercises (voice-startup.test.js covers the audio from the Mac).
const macHas = new Set();
const fetched = [];
globalThis.fetch = async (_url, init) => {
  const { texts } = JSON.parse(init.body);
  fetched.push(...texts);
  const speech = texts.filter((t) => macHas.has(t)).map((text) => ({ text, skip: 0, mp3: btoa(text),
    words: [...text.matchAll(/\S+/g)].map((m, i) => ({ offset: m.index, start: i * 0.3 })), duration: (text.match(/\S+/g).length) * 0.3 }));
  return { ok: true, status: 200, json: async () => ({ speech }) };
};
const voice = await import('../src/lib/voice');
const narrator = await import('../src/lib/narrator');
await voice.loadVoice();
await narrator.initNarrator();

const here = { lat: 47.0544, lng: 8.3094 };
const place = (id, at = here, long = false) => ({ id, name: id, category: 'landmark', icon: 'landmark', importance: 5, ...at,
  narration: `${id} opens the story here. A second sentence carries it on. A third sentence ends it.` +
    (long ? ' The tower was rebuilt twice after fires in the old town, and each time the masons kept the original stones where they could, so the lower courses are older than the clock above them.' : '') });
const settle = () => Bun.sleep(70); // the voice's 40 ms ticker
/** Lets `sec` seconds of audio play. */
const play = (sec) => Bun.sleep(sec * 1000);
const start = async (id, at, long) => {
  narrator.clearQueue();
  hang = false;
  narrator.narrateFor({ ...(at ?? here), acc: 5, heading: 0, speed: 0, ts: Date.now() }, undefined); // you're at the place
  narrator.playPlace(place(id, at, long));
  await settle();
};
let now = Date.now();
const later = (ms) => setSystemTime(now += ms);
const said = () => synthesized.at(-1);

test('back from the background with the audio engine dead: the voice is rebuilt and the sentence said again from the word it was on', async () => {
  await start('dead-engine');
  await play(1.0); // a few words in
  const at = narrator.useNarrator().line.at;
  expect(at).toBeGreaterThan(0);
  narrator.appStateChanged('background');
  ctx().dead = true; // iOS stopped the engine: the context still says "running", but its clock no longer moves
  const before = contexts.length, calls = synthesized.length;
  later(5_000); await settle(); // audio is due and the clock hasn't moved for 5 s
  narrator.appStateChanged('active');
  await Bun.sleep(700);
  expect(contexts.length).toBe(before + 1); // a fresh context
  expect(synthesized.length).toBeGreaterThan(calls);
  const transcript = narrator.useNarrator().line.text;
  expect(transcript).toContain(said());
  expect(transcript.startsWith(said())).toBe(false); // from the current word, not from the top
  expect(events.some((e) => e.event === 'voice.repair')).toBe(true);
  // the play controls work afterwards
  await narrator.togglePause();
  expect(narrator.useNarrator().paused).toBe(true);
  expect(ctx().state).toBe('suspended');
  await narrator.togglePause();
  expect(narrator.useNarrator().paused).toBe(false);
  expect(ctx().state).toBe('running');
  setSystemTime(); now = Date.now();
});

test('paused, then away and back: still paused, nothing is said; a context that will not resume is rebuilt when you press play', async () => {
  await start('paused-away');
  await play(0.6);
  await narrator.togglePause();
  const calls = synthesized.length, before = contexts.length;
  for (let i = 0; i < 3; i++) { narrator.appStateChanged('background'); narrator.appStateChanged('inactive'); narrator.appStateChanged('active'); }
  await Bun.sleep(100);
  expect(narrator.useNarrator().paused).toBe(true); // returning never unpauses
  expect(synthesized.length).toBe(calls);
  expect(contexts.length).toBe(before);
  ctx().dead = true; // the session was taken away while paused: resume() no longer starts it
  await narrator.togglePause();
  await Bun.sleep(100);
  expect(narrator.useNarrator().paused).toBe(false);
  expect(contexts.length).toBe(before + 1);
  expect(ctx().state).toBe('running');
  expect(synthesized.length).toBeGreaterThan(calls); // speaking again, from where it was paused
  expect(said().startsWith('paused-away')).toBe(false);
});

test('a synthesis that never returns does not leave play dead: it is dropped, and the next one runs', async () => {
  const originalTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => originalTimeout(fn, ms === 25_000 ? 30 : ms, ...args);
  try {
    hang = true;
    narrator.clearQueue();
    narrator.playPlace(place('stuck'));
    await settle();
    const calls = synthesized.length;
    hang = false;
    await Bun.sleep(120);
    expect(events.some((e) => e.event === 'voice.repair' && e.data.why === 'synthesis stalled')).toBe(true);
    expect(synthesized.length).toBeGreaterThan(calls); // said again: the stuck one no longer blocks the queue
    expect(narrator.useNarrator().now.title).toBe('stuck');
    narrator.replay(); // and the controls still start speech
    await settle();
    expect(said()).toContain('stuck opens the story');
  } finally { globalThis.setTimeout = originalTimeout; }
});

test('the end of an audio interruption (a call, Siri) repairs a dead engine; while paused it stays paused', async () => {
  await start('interrupted');
  await play(0.6);
  listeners.interruption({ type: 'began', shouldResume: false });
  ctx().dead = true;
  const before = contexts.length;
  listeners.interruption({ type: 'ended', shouldResume: true });
  await Bun.sleep(700);
  expect(contexts.length).toBe(before + 1);
  expect(narrator.useNarrator().paused).toBe(false);
  // the same while paused: nothing plays until you press play
  await narrator.togglePause();
  ctx().dead = true;
  const calls = synthesized.length;
  listeners.interruption({ type: 'ended', shouldResume: true });
  await Bun.sleep(100);
  expect(narrator.useNarrator().paused).toBe(true);
  expect(synthesized.length).toBe(calls);
});

test('repeated trips to the background while playing a healthy voice change nothing', async () => {
  ctx().dead = false; // the last test left its context dead
  await start('healthy');
  await Bun.sleep(100);
  const before = contexts.length, repairs = events.filter((e) => e.event === 'voice.repair').length;
  for (let i = 0; i < 5; i++) {
    narrator.appStateChanged('background');
    await play(0.3);
    narrator.appStateChanged('active');
    await play(0.3);
  }
  await Bun.sleep(700);
  expect(contexts.length).toBe(before);
  expect(events.filter((e) => e.event === 'voice.repair').length).toBe(repairs);
  expect(narrator.useNarrator().now?.title).toBe('healthy');
});

test('paused, then walked on far away: pressing play drops the stale story instead of resuming it', async () => {
  await start('left-behind');
  narrator.narrateFor({ ...here, acc: 5, heading: 0, speed: 1.3, ts: Date.now() }, undefined);
  await play(0.6);
  await narrator.togglePause();
  const far = { lat: here.lat + 0.004, lng: here.lng, acc: 5, heading: 0, speed: 1.3 }; // ~450 m north
  narrator.narrateFor({ ...far, ts: Date.now() }, undefined);
  narrator.narrateFor({ ...far, ts: Date.now() + 2000 }, undefined);
  expect(narrator.useNarrator().now.title).toBe('left-behind'); // nothing is cut while paused
  const calls = synthesized.length;
  await narrator.togglePause();
  await settle();
  expect(narrator.useNarrator().now?.title).not.toBe('left-behind');
  expect(synthesized.slice(calls).some((t) => t.includes('left-behind'))).toBe(false);
  expect(events.some((e) => e.event === 'playback.resume_stale')).toBe(true);
});

// ---------------------------------------------------------------- speed
// Kokoro takes ~1.5 s to make a chunk here (synthDelay). Word reports are what the transcript and the next piece follow,
// so their spacing is the speed the listener hears (each word is 0.3 s of 1× speech in this double).
const wordTimes = () => {
  const times = [];
  const off = narrator.useNarrator; // the transcript position moves on each reported word
  let last = off().line?.at;
  const iv = setInterval(() => { const at = off().line?.at; if (at !== last) { times.push(performance.now()); last = at; } }, 5);
  return { times, stop: () => clearInterval(iv) };
};
const gaps = (t) => t.slice(1).map((x, i) => x - t[i]);
const median = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1];
const setRate = (r) => { while (narrator.useNarrator().rate !== r) narrator.cycleRate(); };

test('changing speed takes effect on the word being said: no new synthesis, no stall, and the words come at the new speed', async () => {
  ctx().dead = false;
  setRate(1);
  synthDelay = 1.5;
  try {
    await start('speedy', here, true);
    await Bun.sleep(1700); // first chunk made and playing
    const calls = synthesized.length;
    const w1 = wordTimes(); await Bun.sleep(1300); w1.stop();
    const tap = performance.now();
    narrator.cycleRate(); // → 1.25
    expect(narrator.useNarrator().rate).toBe(1.25);
    const w2 = wordTimes(); await Bun.sleep(1300); w2.stop();
    narrator.cycleRate(); // → 1.5
    const w3 = wordTimes(); await Bun.sleep(1300); w3.stop();
    expect(synthesized.length).toBe(calls); // nothing synthesized again
    const delay = w2.times[0] - tap;
    expect(delay).toBeLessThan(350); // next word within one word's time, not a synthesis (1.5 s) later
    const speedOf = (w) => 300 / median(gaps(w.times)); // 0.3 s of speech per word
    expect(speedOf(w1)).toBeCloseTo(1, 0);
    expect(Math.abs(speedOf(w2) - 1.25)).toBeLessThan(0.12);
    expect(Math.abs(speedOf(w3) - 1.5)).toBeLessThan(0.15);
    // the playing sound changed speed in place; every source keeps its pitch (time-stretched)
    const live = ctx().sources.filter((x) => !x.stopped);
    expect(live.every((x) => x.options?.pitchCorrection === true)).toBe(true);
    expect(live.at(-1).playbackRate.value).toBe(1.5);
    console.log(`speed change: next word ${delay.toFixed(0)} ms after the tap; measured ${speedOf(w1).toFixed(2)}× → ${speedOf(w2).toFixed(2)}× → ${speedOf(w3).toFixed(2)}×`);
  } finally { synthDelay = 0; setRate(1); }
}, 15_000);

test('audio queued behind the current sound is moved to where it now falls, so joins stay seamless at the new speed', async () => {
  ctx().dead = false;
  setRate(1);
  await start('queued');
  await Bun.sleep(100);
  // a second sentence queued behind the first (as the narrator does ~10 words before the end)
  const c = ctx(), first = c.sources.at(-1);
  const queuedBefore = c.sources.length;
  narrator.cycleRate(); // → 1.25
  // the first sound keeps playing (sped up), nothing restarted from the top
  expect(first.stopped).toBeUndefined();
  expect(first.playbackRate.value).toBe(1.25);
  expect(c.sources.length).toBe(queuedBefore); // nothing not yet started was waiting here
  setRate(1);
});

test('rapid speed taps, while paused, and while a chunk is still being made: no stall, and the last choice wins', async () => {
  ctx().dead = false;
  setRate(1);
  synthDelay = 0.8;
  try {
    await start('rapid-speed', here, true);
    await Bun.sleep(1000);
    const calls = synthesized.length;
    for (let i = 0; i < 7; i++) narrator.cycleRate(); // 1.25, 1.5, 1, 1.25, 1.5, 1, 1.25
    expect(narrator.useNarrator().rate).toBe(1.25);
    expect(ctx().sources.filter((x) => !x.stopped).at(-1).playbackRate.value).toBe(1.25);
    // paused: the speed changes, the pause holds, and resuming plays at the new speed without a stall
    await narrator.togglePause();
    narrator.cycleRate(); // → 1.5
    await Bun.sleep(200);
    expect(narrator.useNarrator().paused).toBe(true);
    const at = narrator.useNarrator().line.at;
    await narrator.togglePause();
    const w = wordTimes(); await Bun.sleep(900); w.stop();
    expect(narrator.useNarrator().line.at).toBeGreaterThan(at);
    expect(Math.abs(300 / median(gaps(w.times)) - 1.5)).toBeLessThan(0.2);
    expect(synthesized.length).toBe(calls);
    // a chunk still being made when the speed changes arrives at the new speed
    narrator.cycleRate(); // → 1
    narrator.playPlace(place('mid-synthesis'));
    await Bun.sleep(100); // synthesizing
    narrator.cycleRate(); // → 1.25
    await Bun.sleep(900);
    expect(ctx().sources.filter((x) => !x.stopped).at(-1).playbackRate.value).toBe(1.25);
  } finally { synthDelay = 0; setRate(1); }
}, 15_000);

test('the speed survives a repaired voice (back from the background with a dead engine)', async () => {
  ctx().dead = false;
  setRate(1.5);
  await start('rate-after-repair');
  await Bun.sleep(200);
  ctx().dead = true;
  const before = contexts.length;
  narrator.appStateChanged('active');
  await Bun.sleep(900);
  expect(contexts.length).toBe(before + 1);
  expect(ctx().sources.at(-1).playbackRate.value).toBe(1.5);
  setRate(1);
});

test('paused: the word timer stops (no polling through a pause) and starts again on resume', async () => {
  voice.stopKokoro();
  const words = [];
  voice.speakKokoro('One two three four five six seven eight.', { onWord: (at) => words.push(at), onDone() {} });
  await settle();
  expect(voice.voiceTimerRunning()).toBe(true);
  expect(await voice.pauseKokoro()).toBe(true);
  expect(voice.voiceTimerRunning()).toBe(false);
  const heard = words.length;
  await play(0.7);
  expect(words.length).toBe(heard); // nothing reported while held
  await voice.resumeKokoro();
  expect(voice.voiceTimerRunning()).toBe(true);
  await play(0.7);
  expect(words.length).toBeGreaterThan(heard);
  voice.stopKokoro();
  expect(voice.voiceTimerRunning()).toBe(false);
});

test('a synthesis cut short by an abandoned one finishing is continued from the next word, not left unsaid', async () => {
  voice.stopKokoro();
  const text = 'Alpha beta gamma delta epsilon.';
  const words = [];
  let done = false;
  cutAfter = 2;
  synthesized.length = 0;
  voice.speakKokoro(text, { onWord: (at) => words.push(at), onDone: () => { done = true; } });
  await play(2);
  expect(synthesized).toEqual([text, 'gamma delta epsilon.']);
  expect(words).toEqual([0, 6, 11, 17, 23]); // every word, at its place in the whole text
  expect(done).toBe(true);
  expect(events.some((e) => e.event === 'voice.synthesis_cut')).toBe(true);
});

test('a cue from the Mac joins the narration the phone said exactly, at every speed: no synthesis, no added or lost gap', async () => {
  const cue = "That's behind you, to the left.";
  macHas.add(cue);
  for (const rate of [1, 1.25, 1.5]) {
    voice.stopKokoro();
    voice.setKokoroRate(rate);
    synthesized.length = 0;
    const before = ctx().sources?.length ?? 0;
    const words = [];
    let finished = false;
    voice.speakKokoro('Sailors could see it from the water.', { onWord() {}, onDone() {} });
    voice.speakKokoro(cue, { onWord: (at) => words.push(at), onDone: () => { finished = true; } });
    await settle();
    expect(synthesized).toEqual(['Sailors could see it from the water.']); // the cue came from the Mac
    const [a, b] = ctx().sources.slice(before);
    // the cue starts exactly where the sentence's audio ends
    expect(b.when - a.when).toBeCloseTo((7 * 0.3) / rate, 2);
    expect(a.options?.pitchCorrection && b.options?.pitchCorrection).toBe(true);
    expect(b.playbackRate.value).toBe(rate);
    while (!finished) await play(0.1);
    expect(words).toEqual([0, 7, 14, 19, 22, 26]);
  }
  voice.setKokoroRate(1);
  macHas.clear();
}, 20_000);

// The iOS audio session ducks other apps for as long as it is active, playing or not. These follow every activation
// through the real voice module against a stand-in for the native audio library: they show when the app asks iOS to
// take and give back the session, not what a real iPhone's volume does.
const held = () => voice.audioSessionHeld();
const idleOut = () => play(1.5); // longer than the 1.2 s grace after the last audio

test('session: let go at launch and while audio is fetched ahead; nothing ducks other audio when idle', async () => {
  voice.stopKokoro();
  await idleOut();
  expect(held()).toBe(false);
  expect(ctx().state).toBe('suspended');
  expect(session.at(-1)).toBe(false);
  const before = session.length;
  macHas.add("That's to the northwest.");
  voice.prefetchSpeech(["That's to the northwest."]);
  for (let i = 0; i < 30 && !voice.madeSpeech().includes("That's to the northwest."); i++) await play(0.1);
  expect(voice.madeSpeech()).toContain("That's to the northwest.");
  expect(session.length).toBe(before); // fetching audio ahead never takes the session
  expect(held()).toBe(false);
}, 10_000);

test('session: held through consecutive sentences without pumping, given back about a second after the last one', async () => {
  voice.stopKokoro();
  await idleOut();
  const before = session.length;
  let done = 0;
  voice.speakKokoro('The first sentence is here.', { onWord() {}, onDone: () => done++ });
  voice.speakKokoro('The second one follows it.', { onWord() {}, onDone: () => done++ });
  await settle();
  expect(held()).toBe(true);
  expect(ctx().state).toBe('running');
  while (done < 1) await play(0.1);
  voice.speakKokoro('A third comes straight after.', { onWord() {}, onDone: () => done++ });
  while (done < 3) await play(0.1);
  expect(held()).toBe(true); // just finished: a short grace, no gap in the session between sentences
  await idleOut();
  expect(held()).toBe(false);
  expect(session.slice(before)).toEqual([true, false]); // once on, once off: no pumping
  expect(ctx().state).toBe('suspended');
}, 15_000);

test('session: a pause gives it back at once and the resume takes it again; a story stopped mid-way lets go too', async () => {
  voice.stopKokoro();
  await idleOut();
  const words = [];
  voice.speakKokoro('One two three four five six seven eight nine ten.', { onWord: (a) => words.push(a), onDone() {} });
  await play(0.4);
  expect(held()).toBe(true);
  expect(await voice.pauseKokoro()).toBe(true);
  await settle();
  expect(held()).toBe(false);
  await voice.resumeKokoro();
  expect(held()).toBe(true);
  const n = words.length;
  await play(0.7);
  expect(words.length).toBeGreaterThan(n);
  voice.stopKokoro();
  await idleOut();
  expect(held()).toBe(false);
}, 10_000);

test('session: a voice repaired while paused stays paused and does not take the session', async () => {
  voice.stopKokoro();
  await idleOut();
  voice.speakKokoro('Long enough to be paused in the middle of it all.', { onWord() {}, onDone() {} });
  await play(0.3);
  await voice.pauseKokoro();
  await settle();
  ctx().dead = true; // iOS stopped the engine while we were away
  await voice.checkVoice('foreground');
  expect(held()).toBe(false);
  expect(ctx().state).toBe('suspended');
  voice.stopKokoro();
}, 10_000);

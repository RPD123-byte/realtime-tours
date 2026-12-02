/**
 * Test-only audio output helpers. Production code (`voice.ts`, `audioOutput.ts`, `narrator.ts`)
 * never knows about muted test playback.
 */

/**
 * Wraps any `AudioOutputFactory` (including the real native `createNativeAudioOutput`) so
 * audio routes through a 0-gain `GainNode` into the real sink. Wired once on output creation:
 * zero per-narration checks, full real decoding + playback + hardware clock, zero speaker sound.
 */
export function withMutedOutput(createOutput) {
  return () => {
    const base = createOutput();
    const gain = base.createGain();
    gain.gain.value = 0;
    gain.connect(base.sink);
    return {
      get state() { return base.state; },
      get currentTime() { return base.currentTime; },
      sink: gain,
      decodeAudioData: (bytes, sampleRate) => base.decodeAudioData(bytes, sampleRate),
      createBuffer: (channels, length, sampleRate) => base.createBuffer(channels, length, sampleRate),
      createBufferSource: (options) => base.createBufferSource(options),
      createGain: () => base.createGain(),
      suspend: () => base.suspend(),
      resume: () => base.resume(),
      close: () => base.close(),
      setAudioSessionActivity: (on) => base.setAudioSessionActivity(on),
      onSystemEvent: (name, cb) => base.onSystemEvent(name, cb),
    };
  };
}

/** In-memory `AudioOutput` with a real-time clock for Bun tests (where iOS CoreAudio isn't present). */
export function createTestAudioOutput() {
  let t = 0;
  let last = performance.now();
  let state = "running";
  const tick = () => {
    const now = performance.now();
    if (state === "running") t += (now - last) / 1000;
    last = now;
  };
  const destination = { kind: "destination", connected: [] };
  return {
    get state() { return state; },
    get currentTime() { tick(); return t; },
    sink: destination,
    decodeAudioData: async () => ({ length: 24000, getChannelData: () => new Float32Array(24000) }),
    createBuffer: (_ch, n) => ({ length: n, copyToChannel() {} }),
    createBufferSource: (options) => ({
      options,
      playbackRate: { value: 1 },
      connect(node) { node?.connected?.push?.(this); },
      start() {},
      stop() {},
      onended: null,
    }),
    createGain: () => ({
      gain: { value: 1 },
      connected: [],
      connect(node) { node?.connected?.push?.(this); },
    }),
    suspend: async () => { tick(); if (state !== "closed") state = "suspended"; },
    resume: async () => { tick(); if (state !== "closed") state = "running"; },
    close: async () => { tick(); state = "closed"; },
    setAudioSessionActivity: async () => {},
    onSystemEvent: () => {},
  };
}

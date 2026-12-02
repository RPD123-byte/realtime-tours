/**
 * Test-only audio output helpers. Re-exports `withMutedOutput` from `audioOutput.ts`
 * alongside an in-memory `AudioOutput` for Bun tests where iOS CoreAudio isn't present.
 */
export { withMutedOutput } from "../src/lib/audioOutput";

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

import type { AudioBuffer, AudioBufferSourceNode, AudioContext, AudioNode, GainNode } from "react-native-audio-api";
import { SPEECH_SAMPLE_RATE } from "../../shared/speech";

export type AudioSessionEvent = { type?: string; [k: string]: unknown };

/**
 * Thin boundary around the device's audio hardware (`react-native-audio-api`).
 *
 * Production connects sources straight to `sink` (`ctx.destination`). Tests can
 * compose a wrapper around an `AudioOutput` (for example routing `sink` through a
 * 0-gain `GainNode`) so the full real voice + audio pipeline runs with no speaker output.
 */
export interface AudioOutput {
  readonly state: AudioContext["state"];
  readonly currentTime: number;
  readonly sink: AudioNode;
  decodeAudioData(bytes: ArrayBuffer, sampleRate: number): Promise<AudioBuffer>;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer;
  createBufferSource(options?: { pitchCorrection: boolean }): AudioBufferSourceNode;
  createGain(): GainNode;
  suspend(): Promise<void>;
  resume(): Promise<void>;
  close(): Promise<void>;
  setAudioSessionActivity(on: boolean): Promise<void>;
  onSystemEvent(name: "interruption" | "routeChange", cb: (e: AudioSessionEvent) => void): void;
}

export type AudioOutputFactory = () => AudioOutput;

/**
 * Wraps any `AudioOutputFactory` so audio routes through a 0-gain `GainNode` into the
 * underlying sink. The full decode, playback, and hardware clock pipeline runs unchanged
 * with zero speaker output (used for iOS Simulator and tests).
 */
export function withMutedOutput(createOutput: AudioOutputFactory): AudioOutputFactory {
  return () => {
    const base = createOutput();
    const gain = base.createGain();
    gain.gain.value = 0;
    gain.connect(base.sink);
    return {
      get state() {
        return base.state;
      },
      get currentTime() {
        return base.currentTime;
      },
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

let configuredSystem = false;

/** Creates a live native `AudioOutput` backed by `react-native-audio-api`. */
export function createNativeAudioOutput(): AudioOutput {
  /* eslint-disable-next-line @typescript-eslint/no-require-imports -- native module, absent in Expo Go */
  const audio: typeof import("react-native-audio-api") = require("react-native-audio-api");
  const { AudioContext, AudioManager } = audio;
  if (!configuredSystem) {
    AudioManager.setSystemOptions({ ios: { category: "playback", mode: "spokenAudio", options: ["duckOthers"] } });
    configuredSystem = true;
  }
  const ctx = new AudioContext({ sampleRate: SPEECH_SAMPLE_RATE });
  let observingInterruptions = false;

  return {
    get state() {
      return ctx.state;
    },
    get currentTime() {
      return ctx.currentTime;
    },
    get sink() {
      return ctx.destination;
    },
    decodeAudioData: (bytes, sampleRate) => audio.decodeAudioData(bytes, sampleRate),
    createBuffer: (channels, length, sampleRate) => ctx.createBuffer(channels, length, sampleRate),
    createBufferSource: (options) => ctx.createBufferSource(options),
    createGain: () => ctx.createGain(),
    suspend: () => ctx.suspend(),
    resume: () => ctx.resume(),
    close: () => ctx.close(),
    setAudioSessionActivity: async (on) => {
      await AudioManager.setAudioSessionActivity?.(on);
    },
    onSystemEvent: (name, cb) => {
      try {
        if (!observingInterruptions) {
          AudioManager.observeAudioInterruptions?.(true);
          observingInterruptions = true;
        }
        AudioManager.addSystemEventListener?.(name, (e) => cb(e as unknown as AudioSessionEvent));
      } catch {
        /* events are diagnostics only */
      }
    },
  };
}

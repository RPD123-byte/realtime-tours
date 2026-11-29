import { sentences } from "../../shared/speech";

/**
 * A story's timeline for the reader: every sentence of every part, and how long each takes to say. The reader's
 * highlight, the ground line, where the Sprinter stands on it, the time left and where a drag lands all read from it.
 * Durations are the real ones of the Mac-rendered audio when the phone has it, otherwise an estimate at Kokoro's pace.
 */
export type TSentence = { text: string; at: number; start: number; dur: number };
export type TPart = { text: string; sentences: TSentence[]; start: number; dur: number };
export type Timeline = { parts: TPart[]; total: number };
export type Pos = { part: number; sentence: number; frac: number };

const WORDS_PER_S = 2.75; // Kokoro at 1×, about 165 words a minute
const SENTENCE_GAP_S = 0.25;
export function estimateSeconds(text: string): number {
  const words = text.split(/\s+/).filter(Boolean).length;
  return Math.max(0.6, words / WORDS_PER_S + SENTENCE_GAP_S);
}

export function buildTimeline(parts: string[], duration: (text: string) => number | undefined): Timeline {
  let t = 0;
  const out = parts.map((text) => {
    const start = t;
    const ss = sentences(text).map((s) => {
      const dur = duration(s.text) ?? estimateSeconds(s.text);
      const x = { text: s.text, at: s.at, start: t, dur };
      t += dur;
      return x;
    });
    return { text, sentences: ss, start, dur: t - start };
  });
  return { parts: out, total: t };
}

const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

/** Seconds from the story's start to this point. */
export function elapsed(tl: Timeline, p: Pos): number {
  const part = tl.parts[clamp(p.part, 0, tl.parts.length - 1)];
  if (!part) return 0;
  if (!part.sentences.length) return part.start;
  const s = part.sentences[clamp(p.sentence, 0, part.sentences.length - 1)];
  return s.start + s.dur * clamp(p.frac, 0, 1);
}

/** How far through the story this is, 0..1. */
export const progressOf = (tl: Timeline, p: Pos) => (tl.total > 0 ? clamp(elapsed(tl, p) / tl.total, 0, 1) : 0);

/** Seconds of speech left at `rate`× from this point. */
export const remainingS = (tl: Timeline, p: Pos, rate = 1) => Math.max(0, tl.total - elapsed(tl, p)) / Math.max(0.1, rate);

/** The sentence playing at fraction `f` (0..1) of the story: a drag lands on the start of it. */
export function locate(tl: Timeline, f: number): Pos {
  const t = clamp(f, 0, 1) * tl.total;
  for (let i = tl.parts.length - 1; i >= 0; i--) {
    const part = tl.parts[i];
    if (part.start > t && i > 0) continue;
    for (let j = part.sentences.length - 1; j >= 0; j--) {
      const s = part.sentences[j];
      if (s.start <= t || j === 0) return { part: i, sentence: j, frac: s.dur ? clamp((t - s.start) / s.dur, 0, 1) : 0 };
    }
    return { part: i, sentence: 0, frac: 0 };
  }
  return { part: 0, sentence: 0, frac: 0 };
}

/** "4 min", "1 min"; under half a minute still says 1 (the reader artifact never said 0 while playing). */
export function minutesLeft(seconds: number): string {
  return `${Math.max(1, Math.round(seconds / 60))} min`;
}

/** The position one sentence on (+1) or back (-1), across parts. */
export function stepSentence(tl: Timeline, p: Pos, dir: 1 | -1): Pos {
  const flat: Pos[] = tl.parts.flatMap((part, i) => part.sentences.map((_, j) => ({ part: i, sentence: j, frac: 0 })));
  const at = flat.findIndex((x) => x.part === p.part && x.sentence === p.sentence);
  return flat[clamp((at < 0 ? 0 : at) + dir, 0, flat.length - 1)] ?? { part: 0, sentence: 0, frac: 0 };
}

import type { Fix } from "../../shared/geo";
import { recordDiagnostic } from "./diagnostics";
import { lastSentenceEnd, lastWordsStart, splitCues } from "./inline";
import type { VoiceEngine } from "./voice";

export type TranscriptLine = { text: string; at: number; rest?: string };

export interface PieceSpeakerHandle {
  /** Ignore word/end callbacks from audio that was just stopped. */
  invalidate(): void;
  /** Re-speak from the word the voice is currently on (after a stop-pause or voice repair). */
  respeak(): void;
}

export interface PieceSpeakerParams {
  voice: VoiceEngine;
  isCurrent: () => boolean;
  isPaused: () => boolean;
  getLine: () => TranscriptLine | null;
  setLine: (line: TranscriptLine | null, at?: number) => void;
  getRate: () => number;
  getItemKey: () => string | undefined;
  getLastFix: () => Fix | null;
  onVoiceUnavailable: () => void;
  scheduleWork: (fn: () => void) => void;
  first: string;
  build: (k: number) => string;
  total: number;
  cueTexts: Set<string>;
  restAfter: (k: number) => string;
  onFinished: () => void;
}

/**
 * Streams pieces into the transcript and feeds whole sentences to `VoiceEngine`.
 *
 * A piece's unfinished trailing sentence waits for the next piece so TTS never pauses mid-sentence.
 * The next piece is built when the voice is ~10 words from the end of what it has (or immediately
 * when nothing whole is ready yet), and queued behind it without a gap.
 */
export function startPieceSpeaker(p: PieceSpeakerParams): PieceSpeakerHandle {
  let prepared = 0;
  const pieceEnd: number[] = [];
  let queuedTo = 0;
  let pending = 0;
  let over = false;
  let era = 0;
  let cur = { k: 0, text: "", offset: 0 };
  let handing = false;
  let prepareDue = false;

  const live = (e: number) => p.isCurrent() && e === era;
  const all = () => p.getLine()?.text ?? "";

  const append = (text: string, k: number) => {
    if (k === 0) {
      p.setLine({ text, at: 0, rest: p.restAfter(0) });
    } else {
      const prev = all();
      const gap = /\S$/.test(prev) && /^[^\s,.;:!?…)\]"'’”]/.test(text) ? " " : "";
      p.setLine({ text: prev + gap + text, at: p.getLine()?.at ?? 0, rest: p.restAfter(k) });
    }
    pieceEnd[k] = all().length;
  };

  const prepareAfter = (k: number): void => {
    if (!p.isCurrent() || prepared > k) return;
    for (let j = k + 1; j < p.total; j++) {
      prepared = j;
      const text = p.build(j);
      if (text.trim()) {
        append(text, j);
        return flush(j);
      }
    }
    prepared = p.total;
    flush(p.total);
  };

  const finish = () => {
    if (over || pending || prepared < p.total || queuedTo < all().trimEnd().length) return;
    recordDiagnostic("playback.complete", { key: p.getItemKey(), text: all(), fix: p.getLastFix() });
    over = true;
    p.onFinished();
  };

  const say = (spaced: string, start: number, k: number, clip = false) => {
    const lead = spaced.length - spaced.trimStart().length;
    const text = spaced.trim();
    const offset = start + lead;
    recordDiagnostic("playback.sentence", {
      key: p.getItemKey(),
      text,
      offset,
      rate: p.getRate(),
      fix: p.getLastFix(),
      voice: "Kokoro",
    });
    const e = era;
    pending++;
    if (pending === 1) cur = { k, text, offset };
    if (__DEV__) console.log(`[narrate]   ${offset ? "…" : ""}${text}`);
    const nearAt = lastWordsStart(text);

    const reached = (at: number) => {
      const line = p.getLine();
      if (!live(e) || !line) return;
      cur = { k, text, offset };
      p.setLine({ ...line, at: offset + at }, offset + at);
    };

    const done = () => {
      if (!live(e)) return;
      pending--;
      prepareAfter(k);
      finish();
    };

    const started = p.voice.speak(text, {
      // A cue clip is too short to time the next piece by: the sentence before it already did.
      onWord: (at) => {
        reached(at);
        if (!clip && at >= nearAt) prepareAfter(k);
      },
      onDone: done,
    });
    if (started) {
      if (nearAt === 0 && !clip) {
        if (handing) prepareDue = true;
        else prepareAfter(k);
      }
      return;
    }

    // A readiness loss must never route narration to another voice.
    recordDiagnostic("playback.voice_unavailable", { key: p.getItemKey(), status: p.voice.status() });
    p.onVoiceUnavailable();
  };

  const flush = (k: number): void => {
    const end = prepared >= p.total ? all().length : lastSentenceEnd(all(), queuedTo);
    const text = all().slice(queuedTo, end);
    if (!text.trim()) return prepared >= p.total ? finish() : prepareAfter(k);
    const offset = queuedTo;
    queuedTo = end;
    // Send each direction cue on its own so it plays as a cached clip ahead of the next piece.
    let from = 0;
    handing = true;
    for (const part of splitCues(text, p.cueTexts)) {
      if (part.trim()) say(part, offset + from, k, p.cueTexts.has(part.trim()));
      from += part.length;
    }
    handing = false;
    if (prepareDue) {
      prepareDue = false;
      prepareAfter(k);
    }
  };

  append(p.first, 0);
  flush(0);

  return {
    invalidate() {
      era++;
    },
    respeak() {
      if (!p.isCurrent() || p.isPaused() || over) return;
      const { k, text, offset } = cur;
      const line = p.getLine();
      let from = Math.max(0, Math.min(text.length, (line?.at ?? offset) - offset));
      while (from > 0 && /\S/.test(text[from - 1])) from--;
      era++;
      pending = 0;
      prepared = k;
      queuedTo = offset + from;
      if (line) p.setLine({ text: line.text.slice(0, pieceEnd[k]), at: queuedTo, rest: p.restAfter(k) });
      p.voice.stop();
      p.scheduleWork(() => {
        if (p.isCurrent() && !p.isPaused()) flush(k);
      });
    },
  };
}

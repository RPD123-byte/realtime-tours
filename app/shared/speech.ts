// Narration audio made on the Mac. Each sentence is rendered once by Kokoro there, kept in the server's database by its
// exact words, and sent to the phone as MP3 with the time each word starts. The phone's own Kokoro is only the fallback
// (offline, or the server can't be reached), so the phone's CPU no longer runs the voice model during a walk.
import { stripMarkers } from "./icons";
import { HANDOFF_PREFIX } from "./types";

/** Which renderer made the audio: a new model, voice or encoder gets a new id, and its audio is made again. */
export const SPEECH_VOICE = "kokoro-af_heart-mps-mp3-v1";
export const SPEECH_SAMPLE_RATE = 24_000;
export const SPEECH_BATCH = 150; // sentences per request: a whole block story (about 50) fits in one
export const SPEECH_MAX_CHARS = 800; // per sentence

/**
 * One rendered sentence. `mp3` is base64. The phone's MP3 decoder doesn't drop the encoder's lead-in, so the speech
 * starts `skip` samples into the decoded audio and lasts `duration` seconds; word starts count from there.
 */
export type Speech = { text: string; duration: number; skip: number; words: { offset: number; start: number }[]; mp3: string };

const END = /[.!?…]+["'’”)\]]*(?=\s|$)/g;
/** `text` cut into its sentences, each trimmed, with where it starts in `text`. Unfinished text at the end is one too. */
export function sentences(text: string): { text: string; at: number }[] {
  const out: { text: string; at: number }[] = [];
  const add = (from: number, to: number) => {
    const raw = text.slice(from, to), lead = raw.length - raw.trimStart().length, t = raw.trim();
    if (t) out.push({ text: t, at: from + lead });
  };
  let from = 0;
  END.lastIndex = 0;
  for (let m; (m = END.exec(text)); ) { add(from, m.index + m[0].length); from = m.index + m[0].length; }
  add(from, text.length);
  return out;
}

/** Ways to point you at the next place, for the story's "There will be more action at X." ({x}: its name). */
export const HANDOFF_PHRASES = [
  "You should check out {x} next.",
  "{x} has much more to learn about.",
  "Next, head over to {x}.",
  "There's plenty more to see at {x}.",
  "{x} is worth the short walk.",
  "If you have a few minutes, {x} makes a good next stop.",
  "The story picks up again at {x}.",
  "Keep going toward {x}; there's more there.",
  "For more, make your way to {x}.",
  "There's more to discover at {x}.",
  "Your next stop could be {x}.",
  "Wander over to {x} next.",
  "{x} has a story of its own.",
  "It's worth carrying on to {x}.",
  "Things get interesting again at {x}.",
  "{x} is a good place to go next.",
  "Don't miss {x}, not far from here.",
  "When you're ready, {x} is waiting.",
  "Save some time for {x}, close by.",
  "Next up: {x}.",
];

/** The handoff sentence at the end of `body`, said with phrase `i` instead. */
export function withHandoffPhrase(body: string, prefix: string, i: number): string {
  const at = body.lastIndexOf(prefix);
  if (at < 0) return body;
  const name = body.slice(at + prefix.length).trim().replace(/[.!]+$/, "");
  const phrase = HANDOFF_PHRASES[i % HANDOFF_PHRASES.length];
  const x = phrase.startsWith("{x}") ? name.charAt(0).toUpperCase() + name.slice(1) : name.replace(/^The /, "the ");
  return `${body.slice(0, at)}${phrase.replace("{x}", x)}`;
}

/**
 * Every sentence a story part can be heard as: its own sentences, and its handoff in each of the phrasings the phone
 * may pick. The phone says whole sentences, cutting the same way (`sentences`), so these are exactly what it asks for.
 */
export function partSentences(body: string): string[] {
  const written = stripMarkers(body);
  const bodies = written.includes(HANDOFF_PREFIX) ? HANDOFF_PHRASES.map((_p, i) => withHandoffPhrase(written, HANDOFF_PREFIX, i)) : [written];
  return [...new Set(bodies.flatMap((b) => sentences(b).map((s) => s.text)))];
}

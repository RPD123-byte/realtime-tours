import { bearing, distanceM, type LatLng } from "../../shared/geo";
import type { RouteStep } from "../../shared/types";

// Where things are, said inside the narrative rather than before it. The narrative names places exactly as the guide
// does; the phone finds those names and, just before each one is spoken, adds where that place is from you right then:
// "…at Torvehallerne, to your right, the stalls…". Pure functions: the narrator decides when to call them.

export type Spot = { name: string; lat: number; lng: number };
/** A place named in a part: `at` is the index just after its name, `places` every place on the block with that name. */
export type Mention = { at: number; name: string; places: Spot[] };

const MIN_NAME = 4; // "Bo", "7" … are too likely to be ordinary words
export const MAX_MENTIONS = 3; // per part: more than that and the directions crowd the story

const isWordChar = (c: string | undefined) => !!c && (c.toLowerCase() !== c.toUpperCase() || (c >= "0" && c <= "9"));

/**
 * The first mention of each place on the block in `text`, longest names first, at most MAX_MENTIONS, in text order.
 * Names match with the guide's capitals ("First" the shop, never "first" the word); a one-word name opening a sentence
 * is skipped too, since any word is capitalised there. Case is only ignored for a leading "the" ("the Round Tower").
 */
export function findMentions(text: string, places: Spot[]): Mention[] {
  const byName = new Map<string, Spot[]>();
  for (const p of places) {
    const n = p.name.trim().replace(/[.\s]+$/, "").toLowerCase();
    if (n.length < MIN_NAME) continue;
    byName.set(n, [...(byName.get(n) ?? []), p]);
  }
  const lower = text.toLowerCase();
  const taken: [number, number][] = []; // ranges claimed by longer names, so "Round Tower" isn't found inside "Round Tower Café"
  const found: Mention[] = [];
  for (const name of [...byName.keys()].sort((a, b) => b.length - a.length)) {
    let mentioned = false;
    const exact = byName.get(name)![0].name.trim().replace(/[.\s]+$/, "").replace(/^the /i, "");
    for (let i = lower.indexOf(name); i >= 0; i = lower.indexOf(name, i + 1)) {
      const end = i + name.length;
      if (isWordChar(lower[i - 1]) || isWordChar(lower[end])) continue;
      if (!text.slice(i, end).endsWith(exact)) continue; // capitals must match
      if (!/\s/.test(exact) && /(^|[.!?]["”’]?\s+)$/.test(text.slice(0, i))) continue; // "First, …" is a word, not the shop
      if (taken.some(([a, b]) => i < b && end > a)) continue;
      taken.push([i, end]);
      // "the Round Tower's ramp": a direction after the name would split the phrase, so wait for a plain mention
      if (mentioned || /^['’]s\b/.test(text.slice(end))) continue;
      mentioned = true;
      found.push({ at: end, name: text.slice(i, end), places: byName.get(name)! });
    }
  }
  return found.sort((a, b) => a.at - b.at).slice(0, MAX_MENTIONS);
}

/** Splits a part at its mentions: pieces[0] ends with the first name, pieces[k] starts right after the k-th name. */
export function splitAt(text: string, mentions: Mention[]): string[] {
  const cuts = mentions.map((m) => m.at);
  return [0, ...cuts].map((from, k) => text.slice(from, cuts[k] ?? text.length));
}

/** Puts a direction right after the name that ends the previous piece: ", to your right," (or ", to your right" before punctuation). */
export function withDirection(piece: string, phrase: string): string {
  if (!phrase) return piece;
  return /^[.,;:!?]/.test(piece) ? `, ${phrase}${piece}` : `, ${phrase},${piece}`;
}

const COMPASS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
const relAngle = (b: number, h: number) => (b - h + 360) % 360;

/** "to your right", "behind you", "around the block", "right here" … for a place on your block. */
export function inlineDirection(you: LatLng, places: Spot[], heading: number | null): string {
  const p = [...places].sort((a, b) => distanceM(you, a) - distanceM(you, b))[0];
  if (!p) return "";
  const d = distanceM(you, p);
  if (d <= 15) return "right here";
  const b = bearing(you, p);
  if (heading == null) return d > 80 ? "around the block" : `to the ${COMPASS[Math.round(b / 45) % 8]}`;
  const r = relAngle(b, heading);
  const behind = r >= 130 && r < 230;
  if (d > 80 || (behind && d > 40)) return "around the block";
  if (r < 30 || r >= 330) return "ahead of you";
  if (r < 75) return "ahead to your right";
  if (r < 130) return "to your right";
  if (behind) return "behind you";
  if (r < 285) return "to your left";
  return "ahead to your left";
}

const distance = (m: number) => (m < 150 ? `about ${Math.max(10, Math.round(m / 10) * 10)} metres` : `about ${Math.max(1, Math.round(m / 200))} block${Math.round(m / 200) > 1 ? "s" : ""}`);

/**
 * "To get to Kultorvet, turn to your right and walk about 2 blocks, then turn left and walk about 80 metres."
 * From Apple Maps' walking steps and which way you face now. Legs that keep roughly the same direction are merged.
 */
export function routeSentence(name: string, steps: RouteStep[], you: LatLng, heading: number | null): string {
  const legs: { bearing: number; m: number }[] = [];
  let from: LatLng = you;
  for (const s of steps) {
    const b = bearing(from, { lat: s.toward_lat, lng: s.toward_lng });
    const last = legs[legs.length - 1];
    const turn = last ? ((b - last.bearing + 540) % 360) - 180 : 0;
    if (last && (Math.abs(turn) < 35 || s.distance_m < 15)) last.m += s.distance_m;
    else legs.push({ bearing: b, m: s.distance_m });
    from = { lat: s.lat, lng: s.lng };
  }
  if (!legs.length) return "";
  const total = legs.reduce((n, l) => n + l.m, 0);
  if (total < 40) return "";
  let first: string;
  if (heading == null) first = `head ${COMPASS[Math.round(legs[0].bearing / 45) % 8]}`;
  else {
    const r = relAngle(legs[0].bearing, heading);
    first = r < 35 || r >= 325 ? "go straight" : r < 150 ? "turn to your right" : r < 210 ? "turn around" : "turn to your left";
  }
  let out = `To get to ${name}, ${first} and walk ${distance(legs[0].m)}`;
  if (legs[1]) {
    const t = ((legs[1].bearing - legs[0].bearing + 540) % 360) - 180;
    out += `, then turn ${t > 0 ? "right" : "left"} and walk ${distance(legs[1].m)}`;
    if (legs.length > 2) out += " and follow the street from there";
  }
  return `${out}.`;
}

/** Character index where the last `words` words of `text` begin (0 when it's shorter than that). */
export function lastWordsStart(text: string, words = 10): number {
  const starts: number[] = [];
  const re = /\S+/g;
  for (let m; (m = re.exec(text)); ) starts.push(m.index);
  return starts.length > words ? starts[starts.length - words] : 0;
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

/** Index just past the last sentence end in `text` at or after `from` (closing quotes included); `from` if there's none. */
export function lastSentenceEnd(text: string, from = 0): number {
  let end = from;
  const re = /[.!?…]+["'’”)\]]*(?=\s|$)/g;
  re.lastIndex = from;
  for (let m; (m = re.exec(text)); ) end = m.index + m[0].length;
  return end;
}

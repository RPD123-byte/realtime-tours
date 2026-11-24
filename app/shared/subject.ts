import { bearing, distanceM, type LatLng } from "./geo";

// What a story is about, and how far you are from it. Three ideas kept apart:
//  - the research area (street block or 200 m grid cell) only batches and caches content;
//  - a subject is the thing a story part describes: a place pin, and its building outline when one is known;
//  - relevance is whether that subject is still around you. It is measured to the subject, never to the research area,
//    so a waterfront or plaza that falls back to a grid cell still ends a story you've walked away from.
// A building outline tells us where the walls are. It cannot tell us what you can see: nothing here claims visibility.

/** A described thing: its map pin and, when the server matched one, its building outline (OpenStreetMap). */
export type Subject = { name: string; lat: number; lng: number; footprint?: LatLng[];
  /** leave distance override: a street block used as the subject is left as soon as you're clearly across its street */
  leaveM?: number };

const M_PER_DEG = 111_320;

export function insideRing(ring: LatLng[], p: LatLng): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.lat > p.lat) !== (b.lat > p.lat) && p.lng < (b.lng - a.lng) * (p.lat - a.lat) / (b.lat - a.lat) + a.lng) inside = !inside;
  }
  return inside;
}

/** The point of a ring's edge closest to `p`, and how far it is in metres. */
export function nearestOnRing(ring: LatLng[], p: LatLng): { point: LatLng; d: number } {
  const scale = Math.cos(p.lat * Math.PI / 180);
  let best = { point: ring[0], d: Infinity };
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const ax = (a.lng - p.lng) * scale, ay = a.lat - p.lat;
    const dx = (b.lng - a.lng) * scale, dy = b.lat - a.lat;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    const d = Math.hypot(ax + t * dx, ay + t * dy) * M_PER_DEG;
    if (d < best.d) best = { point: { lat: a.lat + t * (b.lat - a.lat), lng: a.lng + t * (b.lng - a.lng) }, d };
  }
  return best;
}

/** How far you are from a subject, and the point to face. `outline` is false when only a pin is known. */
export function measure(p: LatLng, s: Subject): { d: number; toward: LatLng; outline: boolean; inside: boolean } {
  if (s.footprint && s.footprint.length >= 3) {
    if (insideRing(s.footprint, p)) return { d: 0, toward: s, outline: true, inside: true };
    const n = nearestOnRing(s.footprint, p);
    return { d: n.d, toward: n.point, outline: true, inside: false };
  }
  return { d: distanceM(p, s), toward: s, outline: false, inside: false };
}

/** The nearest of several subjects (same-named places, or everything a story part is about). */
export function nearestSubject(p: LatLng, subjects: Subject[]) {
  let best: (ReturnType<typeof measure> & { s: Subject }) | undefined;
  for (const s of subjects) { const m = measure(p, s); if (!best || m.d < best.d) best = { ...m, s }; }
  return best;
}

// ---------------------------------------------------------------- directions

// A pin may sit anywhere inside a large building (Apple's pin for a concert hall can be 60 m from the wall beside you),
// so pin-only claims stay vaguer and stop sooner than outline-based ones.
const RIGHT_HERE_PIN_M = 15;
const BESIDE_OUTLINE_M = 8;
const MAX_PIN_M = 120; // beyond this a pin-only direction is too unreliable to say
const MAX_OUTLINE_M = 200;
const SAY_DISTANCE_M = 10; // beyond this every cue says how far: "to your right" alone reads as "here, beside you"

const COMPASS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];
const rel = (b: number, h: number) => (b - h + 360) % 360;
const roughM = (d: number) => (d < 100 ? Math.max(10, Math.round(d / 10) * 10) : Math.round(d / 50) * 50);

/**
 * One of eight 45° sectors around the way you face (r: bearing minus heading, degrees). Shared by every spoken direction,
 * so a story's inline cue and a place's opening line never disagree.
 */
export function sector(r: number): string {
  r = ((r % 360) + 360) % 360;
  if (r < 22.5 || r >= 337.5) return "ahead of you";
  if (r < 67.5) return "ahead to your right";
  if (r < 112.5) return "to your right";
  if (r < 157.5) return "behind you to the right";
  if (r < 202.5) return "behind you";
  if (r < 247.5) return "behind you to the left";
  if (r < 292.5) return "to your left";
  return "ahead to your left";
}
/** The direction words of a cue, without its distance or what's in between: "about 60 metres behind you" → "behind you". */
export const cueDirection = (cue: string) => cue.replace(/^about \d+ metres /, "").replace(/, past the buildings in between$/, "").replace(/^ahead$/, "ahead of you");

/**
 * Whether the straight line a→b passes through the ring's edge (local flat coordinates; fine over a few hundred metres).
 * The last END_M before b and the first END_M after a don't count: a façade you stand against or the subject's own wall
 * shared with a neighbour is not "in between".
 */
const END_M = 2;
function crossesRing(a: LatLng, b: LatLng, ring: LatLng[]): boolean {
  const k = Math.cos(a.lat * Math.PI / 180);
  const P = (q: LatLng) => [(q.lng - a.lng) * k * M_PER_DEG, (q.lat - a.lat) * M_PER_DEG] as const;
  const [ex, ey] = P(b), len = Math.hypot(ex, ey);
  if (len <= 2 * END_M) return false;
  const ux = ex / len, uy = ey / len;
  const x0 = ux * END_M, y0 = uy * END_M, x1 = ex - ux * END_M, y1 = ey - uy * END_M;
  const side = (px: number, py: number, qx: number, qy: number, x: number, y: number) => Math.sign((qx - px) * (y - py) - (qy - py) * (x - px));
  for (let i = 0; i < ring.length; i++) {
    const [cx, cy] = P(ring[i]), [dx, dy] = P(ring[(i + 1) % ring.length]);
    if (side(x0, y0, x1, y1, cx, cy) * side(x0, y0, x1, y1, dx, dy) < 0 && side(cx, cy, dx, dy, x0, y0) * side(cx, cy, dx, dy, x1, y1) < 0) return true;
  }
  return false;
}

/** A building outline as the phone gets it: a ring, or a flattened [lat, lng, …] wall from the guide. */
export type Wall = LatLng[] | number[];
const ringOf = (w: Wall): LatLng[] => typeof w[0] === "number"
  ? Array.from({ length: w.length >> 1 }, (_, i) => ({ lat: (w as number[])[2 * i], lng: (w as number[])[2 * i + 1] }))
  : w as LatLng[];

/**
 * Whether a known building outline stands across the straight line from you to a subject: then "to your right" alone
 * would wrongly suggest it's in view. Only outlines we have count, and having none is no claim either way. The subject's
 * own outline, one you're inside, and one the subject's pin sits in (a restaurant inside its hotel) never count.
 */
export function wallInTheWay(you: LatLng, to: LatLng, subject: Subject, walls: Wall[]): boolean {
  for (const w of walls) {
    const r = ringOf(w);
    if (r.length < 3 || r === subject.footprint || insideRing(r, you) || insideRing(r, subject)) continue;
    if (subject.footprint && r.length === subject.footprint.length && r.every((q, i) => Math.abs(q.lat - subject.footprint![i].lat) < 1e-6 && Math.abs(q.lng - subject.footprint![i].lng) < 1e-6)) continue;
    if (crossesRing(you, to, r)) return true;
  }
  return false;
}

/**
 * Where a subject is from you, said inside the story: "right beside you", "about 20 metres to your right", "about 70
 * metres to your right, past the buildings in between". A bearing, never a claim that you can see it: past 10 m the
 * distance is always said, and a known building outline across the straight line is mentioned (never named: a shop's
 * pin matches whatever building it sits in, so a name would mislead). Never a walking instruction ("keep
 * walking right"), which needs a route along streets (the handoff's routed sentence), and never "around the block".
 * Says nothing ("") rather than guess: when the fix is less precise than the distance itself, or a pin-only subject is far.
 * `walls`: building outlines around, which may stand in between.
 */
export function directionTo(you: LatLng & { acc?: number | null }, subjects: Subject[], heading: number | null, walls: Wall[] = []): string {
  const m = nearestSubject(you, subjects);
  if (!m) return "";
  const acc = you.acc ?? 0;
  if (acc > m.d * 0.6 && acc > RIGHT_HERE_PIN_M) return ""; // the fix can't tell where you are relative to it
  if (m.inside) return "right here";
  if (m.outline ? m.d <= BESIDE_OUTLINE_M : m.d <= RIGHT_HERE_PIN_M) return m.outline ? "right beside you" : "right here";
  if (acc > m.d * 0.6) return "";
  if (m.d > (m.outline ? MAX_OUTLINE_M : MAX_PIN_M)) return "";
  const b = bearing(you, m.toward);
  const where = heading == null ? `to the ${COMPASS[Math.round(b / 45) % 8]}` : sector(rel(b, heading));
  if (m.d <= SAY_DISTANCE_M) return where;
  const hidden = wallInTheWay(you, m.toward, m.s, walls);
  return `about ${roughM(m.d)} metres ${where.replace(/ of you$/, "")}${hidden ? ", past the buildings in between" : ""}`;
}

/**
 * The way you're walking from recent GPS courses (degrees): their circular mean, or null when they disagree too much to
 * say (turning, wandering). A single course wobbles ±30° at walking pace; the mean holds steady.
 */
export function meanCourse(headings: number[]): number | null {
  if (!headings.length) return null;
  const x = headings.reduce((a, h) => a + Math.cos(h * Math.PI / 180), 0), y = headings.reduce((a, h) => a + Math.sin(h * Math.PI / 180), 0);
  if (Math.hypot(x, y) / headings.length < 0.5) return null;
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

// ---------------------------------------------------------------- relevance

/** You've left a subject once you're this far from it (outline, or the research block used as one). */
export const LEAVE_OUTLINE_M = 60;
/** Pin-only: the pin may be far inside a large building, so leaving needs more distance. */
export const LEAVE_PIN_M = 110;
export const leaveDistance = (m: { s: Subject; outline: boolean }) => m.s.leaveM ?? (m.outline ? LEAVE_OUTLINE_M : LEAVE_PIN_M);
const AWAY_M = 15; // farther than when the part started by at least this much
const CONFIRM = 2; // consecutive precise fixes
const MAX_ACC_M = 25; // a worse fix (indoors, urban canyon) never ends a story

/**
 * Tracks one playing story part against its subjects. `update` returns true once you have clearly left every one of
 * them: each beyond its leave distance (plus the fix's uncertainty) and farther than when the part started, on CONFIRM
 * consecutive precise fixes. Standing still, GPS jitter and poor fixes never end a part. A large building's outline keeps
 * a part going while you walk along it, however far its pin is.
 */
export class Relevance {
  private start: (number | null)[];
  private streak = 0;
  constructor(readonly subjects: Subject[]) { this.start = subjects.map(() => null); }
  /** The subject you're most within range of (smallest distance relative to its own leave distance). */
  distance(p: LatLng) {
    let best: (ReturnType<typeof measure> & { s: Subject }) | null = null;
    for (const s of this.subjects) { const m = { ...measure(p, s), s }; if (!best || m.d - leaveDistance(m) < best.d - leaveDistance(best)) best = m; }
    return best;
  }
  update(p: LatLng & { acc?: number | null }): boolean {
    if (!this.subjects.length) return false;
    if (p.acc != null && p.acc > MAX_ACC_M) return false; // hold, don't reset the streak on one bad fix
    // measure every subject first: each keeps the distance it had when the part started (no short-circuit)
    const now = this.subjects.map((s, i) => { const m = { ...measure(p, s), s }; this.start[i] ??= m.d; return m; });
    const gone = now.every((m, i) => m.d > leaveDistance(m) + (p.acc ?? 0) && m.d > this.start[i]! + AWAY_M);
    this.streak = gone ? this.streak + 1 : 0;
    return this.streak >= CONFIRM;
  }
}

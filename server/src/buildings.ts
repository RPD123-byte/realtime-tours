import type { LatLng } from "../../shared/geo";
import { insideRing, nearestOnRing } from "../../shared/subject";
import type { GuidePlace, TileGuide } from "../../shared/types";

// Building outlines from the same OpenStreetMap download as the street blocks, matched to Apple Maps places so the phone
// can measure distance and direction to a building's walls instead of its pin. An outline says where the walls are,
// never what you can see. Places with no confident match keep their pin only, and the phone stays vaguer for them.

export type Building = { id: number; name?: string; ring: LatLng[]; areaM2: number };

const MAX_AREA_M2 = 80_000; // larger "buildings" are usually site outlines (campuses, rail yards), not walls you face
const NAMED_NEAR_M = 20; // a same-named outline this close to the pin counts when the pin falls just outside it
const MAX_POINTS = 64;

function areaM2(ring: LatLng[]): number {
  const p0 = ring[0], k = Math.cos(p0.lat * Math.PI / 180) * 111_320 ** 2;
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    sum += (p.lng - p0.lng) * (q.lat - p0.lat) - (q.lng - p0.lng) * (p.lat - p0.lat);
  }
  return Math.abs(sum / 2) * k;
}

/** Keeps every n-th point so a detailed outline stays small on the wire; the first point is kept. */
function thin(ring: LatLng[]): LatLng[] {
  if (ring.length <= MAX_POINTS) return ring;
  const step = ring.length / MAX_POINTS;
  return Array.from({ length: MAX_POINTS }, (_, i) => ring[Math.floor(i * step)]);
}

/** Closed building ways, and closed outer ways of building multipolygons, from an OSM map.json response. */
export function mapBuildings(elements: any[]): Building[] {
  const nodes = new Map<number, LatLng>(elements.filter(e => e.type === "node").map(e => [e.id, { lat: e.lat, lng: e.lon }]));
  const ways = new Map<number, any>(elements.filter(e => e.type === "way").map(e => [e.id, e]));
  const ringOf = (w: any): LatLng[] | null => {
    if (!w?.nodes || w.nodes.length < 4 || w.nodes[0] !== w.nodes.at(-1) || !w.nodes.every((n: number) => nodes.has(n))) return null;
    return w.nodes.slice(0, -1).map((n: number) => nodes.get(n)!);
  };
  const out: Building[] = [];
  const add = (id: number, tags: any, ring: LatLng[] | null) => {
    if (!ring) return;
    const a = areaM2(ring);
    if (a < 20 || a > MAX_AREA_M2) return;
    out.push({ id, name: tags?.name, ring: thin(ring), areaM2: a });
  };
  for (const w of ways.values()) if (w.tags?.building && w.tags.building !== "no") add(w.id, w.tags, ringOf(w));
  for (const r of elements) {
    if (r.type !== "relation" || r.tags?.type !== "multipolygon" || !r.tags?.building) continue;
    for (const m of r.members ?? []) if (m.type === "way" && m.role === "outer") add(r.id, r.tags, ringOf(ways.get(m.ref)));
  }
  return out;
}

const norm = (s?: string) => (s ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const sameName = (a?: string, b?: string) => {
  const x = norm(a), y = norm(b);
  return !!x && !!y && (x === y || (x.length >= 6 && y.includes(x)) || (y.length >= 6 && x.includes(y)));
};

/**
 * The outline for a place: an outline containing its pin (a same-named one first, else the smallest, so a shop's pin
 * in a big block picks its own building), or a same-named outline within NAMED_NEAR_M. Otherwise none.
 */
export function matchFootprint(place: { name: string; lat: number; lng: number }, buildings: Iterable<Building>): Building | undefined {
  const containing: Building[] = [];
  let named: { b: Building; d: number } | undefined;
  for (const b of buildings) {
    if (insideRing(b.ring, place)) containing.push(b);
    else if (sameName(b.name, place.name)) {
      const d = nearestOnRing(b.ring, place).d;
      if (d <= NAMED_NEAR_M && (!named || d < named.d)) named = { b, d };
    }
  }
  return containing.find(b => sameName(b.name, place.name)) ?? containing.sort((a, b) => a.areaM2 - b.areaM2)[0] ?? named?.b;
}

const index = new Map<string, Building[]>(); // OSM chunk key -> its buildings
export function registerBuildings(key: string, buildings: Building[]) { index.set(key, buildings); }
const near = (p: LatLng) => {
  const out: Building[] = [];
  for (const list of index.values()) for (const b of list) {
    const q = b.ring[0];
    if (Math.abs(q.lat - p.lat) < 0.004 && Math.abs(q.lng - p.lng) < 0.006) out.push(b);
  }
  return out;
};

const WALL_PAD = 0.0012; // ~130 m around the block's places: anything nearer could stand between you and one of them
const WALL_POINTS = 24;
/** Every outline around the guide's places, small: rings thinned to WALL_POINTS and rounded to ~10 cm, flattened. */
function wallsAround(places: { lat: number; lng: number }[]): number[][] {
  const lat = places.map(p => p.lat), lng = places.map(p => p.lng);
  const s = Math.min(...lat) - WALL_PAD, n = Math.max(...lat) + WALL_PAD;
  const k = Math.cos(lat[0] * Math.PI / 180), w = Math.min(...lng) - WALL_PAD / k, e = Math.max(...lng) + WALL_PAD / k;
  const out: number[][] = [], seen = new Set<number>();
  for (const list of index.values()) for (const b of list) {
    if (seen.has(b.id) || !b.ring.some(q => q.lat > s && q.lat < n && q.lng > w && q.lng < e)) continue;
    seen.add(b.id);
    const step = Math.max(1, b.ring.length / WALL_POINTS);
    const ring = Array.from({ length: Math.min(b.ring.length, WALL_POINTS) }, (_, i) => b.ring[Math.floor(i * step)]);
    out.push(ring.flatMap(q => [+q.lat.toFixed(6), +q.lng.toFixed(6)]));
  }
  return out;
}

/**
 * The guide as sent to the phone: each place's matched outline attached (places that already have one, or no match,
 * keep their pin only), and the building outlines around the block as `walls`.
 */
export function withFootprints(guide: TileGuide): TileGuide {
  if (!guide?.places?.length || !index.size) return guide;
  let changed = false;
  const places = guide.places.map((p: GuidePlace) => {
    if (p.footprint) return p;
    const b = matchFootprint(p, near(p));
    if (!b) return p;
    changed = true;
    return { ...p, footprint: b.ring.map(q => ({ lat: +q.lat.toFixed(7), lng: +q.lng.toFixed(7) })) };
  });
  const walls = guide.walls ?? wallsAround(guide.places);
  return changed || walls.length ? { ...guide, places, ...(walls.length ? { walls } : {}) } : guide;
}

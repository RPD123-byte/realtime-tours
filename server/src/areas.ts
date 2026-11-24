import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync, renameSync } from "node:fs";
import { allAreas, registerAreas, type TourArea } from "../../shared/areas";
import { mapBuildings, registerBuildings } from "./buildings";
import { offset, prefetchPoints, RESEARCH_TIME_S, type Fix, type LatLng } from "../../shared/geo";

export type StreetWay = { id: number; nodes: number[]; geometry: { lat: number; lon: number }[]; tags?: Record<string, string> };

/** Walk directed street edges with the face on the left. OSM shared node ids supply real junctions. */
export function streetAreas(ways: StreetWay[]): TourArea[] {
  const nodes = new Map<number, LatLng>();
  const graph = new Map<number, Set<number>>();
  const edgeNames = new Map<string, string>();
  for (const w of ways) {
    if (!w.geometry || !w.nodes || w.tags?.bridge === "yes" || w.tags?.tunnel === "yes" || Number(w.tags?.layer ?? 0) !== 0) continue;
    for (let i = 0; i < w.nodes.length; i++) {
      const n = w.nodes[i], p = w.geometry[i];
      if (!p) continue;
      nodes.set(n, { lat: p.lat, lng: p.lon });
      if (!graph.has(n)) graph.set(n, new Set());
      if (i && w.nodes[i - 1] !== n) {
        const prev = w.nodes[i - 1];
        graph.get(prev)!.add(n); graph.get(n)!.add(prev);
        if (w.tags?.name) { edgeNames.set(`${prev}:${n}`, w.tags.name); edgeNames.set(`${n}:${prev}`, w.tags.name); }
      }
    }
  }
  const sorted = new Map([...graph].map(([id, adjacent]) => {
    const p = nodes.get(id)!;
    return [id, [...adjacent].sort((a, b) => {
      const x = nodes.get(a)!, y = nodes.get(b)!;
      return Math.atan2(x.lat - p.lat, (x.lng - p.lng) * Math.cos(p.lat * Math.PI / 180)) -
        Math.atan2(y.lat - p.lat, (y.lng - p.lng) * Math.cos(p.lat * Math.PI / 180));
    })];
  }));
  const seen = new Set<string>();
  const result: TourArea[] = [];
  for (const [start, edges] of sorted) for (const target of edges) {
    if (seen.has(`${start}:${target}`)) continue;
    const ring: number[] = [];
    let a = start, b = target, closed = false;
    for (let step = 0; step < 20_000; step++) {
      const key = `${a}:${b}`;
      if (seen.has(key)) { closed = a === start && b === target; break; }
      seen.add(key); ring.push(a);
      const neighbours = sorted.get(b)!;
      const next = neighbours[(neighbours.indexOf(a) + neighbours.length - 1) % neighbours.length];
      a = b; b = next;
    }
    if (!closed || ring.length < 3) continue;
    // Remove backtracking cul-de-sacs: they are not boundaries between two blocks.
    let changed = true;
    while (changed && ring.length >= 3) {
      changed = false;
      for (let i = 0; i < ring.length; i++) if (ring[(i + ring.length - 1) % ring.length] === ring[(i + 1) % ring.length]) {
        const prev = (i + ring.length - 1) % ring.length;
        if (prev < i) ring.splice(prev, 2); else { ring.splice(i, 1); ring.splice(ring.length - 1, 1); }
        changed = true; break;
      }
    }
    if (ring.length < 3) continue;
    const polygon = ring.map(id => nodes.get(id)!);
    // Translate before the shoelace sum to avoid cancellation at world coordinates.
    const p0 = polygon[0];
    const area = polygon.reduce((sum, p, i) => {
      const q = polygon[(i + 1) % polygon.length];
      return sum + (p.lng - p0.lng) * (q.lat - p0.lat) - (q.lng - p0.lng) * (p.lat - p0.lat);
    }, 0) / 2 * 111_320 ** 2 * Math.cos(p0.lat * Math.PI / 180);
    if (area < 1200 || area > 350_000) continue; // reject the exterior face and implausible gaps in coverage
    const bounds = { south: Math.min(...polygon.map(p => p.lat)), north: Math.max(...polygon.map(p => p.lat)),
      west: Math.min(...polygon.map(p => p.lng)), east: Math.max(...polygon.map(p => p.lng)) };
    // Edge set identity is independent of query origin and way order.
    const identity = ring.map((n, i) => [n, ring[(i + 1) % ring.length]].sort((a,b) => a-b).join(":")).sort().join(",");
    const names = [...new Set(ring.map((n,i) => edgeNames.get(`${n}:${ring[(i+1)%ring.length]}`)).filter(Boolean))];
    result.push({ id: `block-${createHash("sha256").update(identity).digest("hex").slice(0, 16)}`,
      name: names.slice(0, 3).join(" · ") || "This block", polygon, bounds, source: "osm-streets" });
  }
  return result;
}


/** Convert the official OSM map endpoint's node references to the same geometry used by the face walker. */
export function mapStreetWays(elements: any[]): StreetWay[] {
  const nodes = new Map<number, { lat: number; lon: number }>(elements.filter(e => e.type === "node").map(e => [e.id, { lat: e.lat, lon: e.lon }]));
  return elements.filter(e => e.type === "way" && /^(primary|secondary|tertiary|unclassified|residential|living_street|pedestrian|service)$/.test(e.tags?.highway ?? "")
    && e.tags?.area !== "yes" && e.nodes?.every((n: number) => nodes.has(n)))
    .map(e => ({ id: e.id, tags: e.tags, nodes: e.nodes, geometry: e.nodes.map((n: number) => nodes.get(n)!) }));
}

const dir = new URL("../data/areas/", import.meta.url);
mkdirSync(dir, { recursive: true });
const saved = new Map<string, number>();
for (const file of readdirSync(dir).filter(f => f.endsWith(".json"))) {
  try {
    const data = JSON.parse(readFileSync(new URL(file, dir), "utf8"));
    registerAreas(data.areas); saved.set(file.slice(0,-5), data.at);
    if (data.buildings) registerBuildings(file.slice(0,-5), data.buildings);
  } catch { /* a broken cache is refetched */ }
}
const pending = new Map<string, Promise<TourArea[]>>();
const retry = new Map<string, number>();
export async function ensureStreetAreas(p: LatLng): Promise<TourArea[]> {
  // Fixed spatial chunks make repeated GPS updates share a single request; padding closes edge blocks.
  const y = Math.floor(p.lat / 0.004), x = Math.floor(p.lng / 0.006);
  const key = `v3_${x}_${y}`; // v3 adds building outlines; v2 files still supply blocks until refetched
  const nearby = () => allAreas().filter(a => a.bounds.north >= p.lat - 0.008 && a.bounds.south <= p.lat + 0.008 && a.bounds.east >= p.lng - 0.012 && a.bounds.west <= p.lng + 0.012);
  if (Date.now() - (saved.get(key) ?? 0) < 30 * 86400_000 || Date.now() < (retry.get(key) ?? 0)) return nearby();
  if (!pending.has(key)) pending.set(key, (async () => {
    const sw = offset({ lat: y * 0.004, lng: x * 0.006 }, 225, 250);
    const ne = offset({ lat: (y+1)*0.004, lng: (x+1)*0.006 }, 45, 250);
    let last: unknown;
    // A small, persistent bbox download avoids depending on overloaded public Overpass interpreters.
    try {
      const url = `https://api.openstreetmap.org/api/0.6/map.json?bbox=${sw.lng},${sw.lat},${ne.lng},${ne.lat}`;
      const res = await fetch(url, { headers: { "User-Agent": "realtime-tours/0.1", Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`street geometry ${res.status}`);
      const json = await res.json() as { elements: any[] };
      const areas = streetAreas(mapStreetWays(json.elements));
      const buildings = mapBuildings(json.elements);
      const at = Date.now();
      const file = new URL(`${key}.json`, dir), temp = new URL(`${key}.tmp`, dir);
      writeFileSync(temp, JSON.stringify({ at, areas, buildings })); renameSync(temp, file);
      registerAreas(areas); registerBuildings(key, buildings); saved.set(key, at);
      console.log(`areas ${key}: ${areas.length} street blocks, ${buildings.length} building outlines`);
      return nearby();
    } catch (error) { last = error; }
    retry.set(key, Date.now() + 60_000);
    console.warn(`Street areas unavailable: ${String(last).slice(0, 120)}`);
    return nearby();
  })().finally(() => pending.delete(key)));
  return pending.get(key)!;
}

/** Load geometry ahead as well as locally, or a cyclist's expanded horizon would still hit grid fallbacks. */
export async function ensureStreetCorridor(fix: Fix, researchTimeS = RESEARCH_TIME_S, load = ensureStreetAreas): Promise<TourArea[]> {
  const found = new Map<string, TourArea>();
  // Chunks are ~400 m wide. A 300 m sample spacing covers the projected corridor with bounded map downloads.
  const points = [fix, ...prefetchPoints(fix, researchTimeS, 300)];
  const chunks = new Map<string, LatLng>();
  for (const point of points) chunks.set(`${Math.floor(point.lng / 0.006)}:${Math.floor(point.lat / 0.004)}`, point);
  // Sequential fetches reuse pending/cache work from subsequent GPS fixes and avoid bursts at the map API.
  for (const point of chunks.values()) for (const area of await load(point)) found.set(area.id, area);
  return [...found.values()];
}

import { inBounds, prefetchDistanceM, prefetchPoints, PREFETCH, RESEARCH_TIME_S, registerAreaBounds, tileIdAt, type Bounds, type LatLng } from "./geo";

/** A real street-bounded face, shared with the phone and saved with its guide for offline use. */
export type TourArea = { id: string; name: string; polygon: LatLng[]; bounds: Bounds; source: "osm-streets" };
const areas = new Map<string, TourArea>();
export function registerAreas(items: TourArea[]) { for (const a of items) { areas.set(a.id, a); registerAreaBounds(a.id, a.bounds); } }
export const getArea = (id: string) => areas.get(id);
export const allAreas = () => [...areas.values()];
export function containsArea(area: TourArea, p: LatLng): boolean {
  if (!inBounds(p, area.bounds)) return false;
  let inside = false;
  const ring = area.polygon;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.lat > p.lat) !== (b.lat > p.lat) && p.lng < (b.lng - a.lng) * (p.lat - a.lat) / (b.lat - a.lat) + a.lng) inside = !inside;
  }
  return inside;
}
export function areaIdAt(p: LatLng): string {
  return allAreas().find(a => containsArea(a, p))?.id ?? tileIdAt(p.lat, p.lng);
}
/** Keep the current side of a street through GPS jitter; a real crossing must clear its centreline by 12 m. */
export function activeAreaId(p: LatLng, current?: string | null): string {
  const next = areaIdAt(p);
  const previous = current && getArea(current);
  if (next !== current && previous && distanceToArea(previous, p) < 12) return current!;
  return next;
}
export function distanceToArea(area: TourArea, p: LatLng): number {
  if (containsArea(area, p)) return 0;
  const scale = Math.cos(p.lat * Math.PI / 180);
  let best = Infinity;
  for (let i = 0; i < area.polygon.length; i++) {
    const a = area.polygon[i], b = area.polygon[(i + 1) % area.polygon.length];
    const ax = (a.lng - p.lng) * scale, ay = a.lat - p.lat;
    const dx = (b.lng - a.lng) * scale, dy = b.lat - a.lat;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy) * 111_320);
  }
  return best;
}
/** First intersection of the projected GPS course with a block, in metres. Includes narrow blocks between samples. */
export function areaEntryDistanceM(area: TourArea, p: LatLng, end: LatLng, horizonM: number): number | null {
  if (containsArea(area, p)) return 0;
  const dx = end.lng - p.lng, dy = end.lat - p.lat;
  let first = Infinity;
  for (let i = 0; i < area.polygon.length; i++) {
    const a = area.polygon[i], b = area.polygon[(i + 1) % area.polygon.length];
    const ex = b.lng - a.lng, ey = b.lat - a.lat;
    const denominator = dx * ey - dy * ex;
    if (Math.abs(denominator) < 1e-18) continue;
    const ax = a.lng - p.lng, ay = a.lat - p.lat;
    const t = (ax * ey - ay * ex) / denominator;
    const u = (ax * dy - ay * dx) / denominator;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) first = Math.min(first, t * horizonM);
  }
  return Number.isFinite(first) ? first : null;
}
export function areaRequests(p: LatLng, heading?: number | null, speed?: number | null, current?: string | null, researchTimeS = RESEARCH_TIME_S) {
  const active = activeAreaId(p, current);
  const ids = new Set([active]);
  const points = prefetchPoints({ ...p, heading, speed, ts: 0 }, researchTimeS);
  const end = points.at(-1);
  const horizon = prefetchDistanceM(speed, researchTimeS);
  const ahead = new Map<string, number>();
  // Exact polygon crossings prevent small blocks from falling between the 40 m samples.
  if (end) for (const a of allAreas()) {
    const entry = areaEntryDistanceM(a, p, end, horizon);
    if (entry != null) ahead.set(a.id, entry);
  }
  points.forEach((point, index) => {
    const id = areaIdAt(point);
    if (!ahead.has(id)) ahead.set(id, Math.min((index + 1) * PREFETCH.sampleStepM, horizon));
  });
  for (const [id] of [...ahead].sort((a, b) => a[1] - b[1])) ids.add(id);
  // Nearby side streets remain useful after a turn, but come after blocks on the projected course.
  for (const a of allAreas().sort((a,b) => distanceToArea(a,p) - distanceToArea(b,p)))
    if (distanceToArea(a, p) <= 65) ids.add(a.id);
  return [...ids];
}

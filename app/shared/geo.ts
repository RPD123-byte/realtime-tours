// Pure TS shared by the Bun server, the walk simulator and the Expo app. No runtime imports.

export const TILE_M = 200;
const M_PER_DEG_LAT = 111_320;
const D_LAT = TILE_M / M_PER_DEG_LAT;

export type LatLng = { lat: number; lng: number };
export type Bounds = { south: number; west: number; north: number; east: number };

/** Row-based square grid: each latitude row has its own longitude step so cells are ~200 m wide on the ground. */
function rowDLng(iy: number) {
  const rowLat = (iy + 0.5) * D_LAT;
  return D_LAT / Math.cos((rowLat * Math.PI) / 180);
}

export function tileIdAt(lat: number, lng: number): string {
  const iy = Math.floor(lat / D_LAT);
  const ix = Math.floor(lng / rowDLng(iy));
  return `${ix}:${iy}`;
}

const areaBounds = new Map<string, Bounds>();
export function registerAreaBounds(id: string, bounds: Bounds) { areaBounds.set(id, bounds); }

export function tileBounds(tileId: string): Bounds {
  const area = areaBounds.get(tileId);
  if (area) return area;
  if (tileId.startsWith("block-")) throw new Error(`Unknown street block: ${tileId}`);
  const [ix, iy] = tileId.split(":").map(Number);
  const dLng = rowDLng(iy);
  return { south: iy * D_LAT, north: (iy + 1) * D_LAT, west: ix * dLng, east: (ix + 1) * dLng };
}

export function tileCenter(tileId: string): LatLng {
  const b = tileBounds(tileId);
  return { lat: (b.south + b.north) / 2, lng: (b.west + b.east) / 2 };
}

export function inBounds(p: LatLng, b: Bounds, padM = 0): boolean {
  const padLat = padM / M_PER_DEG_LAT;
  const padLng = padM / (M_PER_DEG_LAT * Math.cos((p.lat * Math.PI) / 180));
  return p.lat >= b.south - padLat && p.lat <= b.north + padLat && p.lng >= b.west - padLng && p.lng <= b.east + padLng;
}

export function distanceM(a: LatLng, b: LatLng): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Move `meters` from p along compass `headingDeg`. */
export function offset(p: LatLng, headingDeg: number, meters: number): LatLng {
  const h = (headingDeg * Math.PI) / 180;
  const dLat = (meters * Math.cos(h)) / M_PER_DEG_LAT;
  const dLng = (meters * Math.sin(h)) / (M_PER_DEG_LAT * Math.cos((p.lat * Math.PI) / 180));
  return { lat: p.lat + dLat, lng: p.lng + dLng };
}

export function bearing(a: LatLng, b: LatLng): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const y = Math.sin(toRad(b.lng - a.lng)) * Math.cos(toRad(b.lat));
  const x = Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) - Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(toRad(b.lng - a.lng));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

// ---------------------------------------------------------------- trigger logic

export type Fix = LatLng & { acc?: number | null; heading?: number | null; speed?: number | null; ts: number;
  alt?: number | null; altAcc?: number | null }; // GPS altitude (m above sea level) and its accuracy

export const TRIGGER = {
  edgeM: 40, // request the neighbour when this close to an edge (spec said 20 m; 40 m gives cold tiles more lead time)
  maxAccM: 50, // ignore jittery fixes
  minSpeed: 0.4, // m/s; below this we don't trust heading
};

// Expected end-to-end time for discovery, research and writing. Retune when the model changes.
// The server can override this through RESEARCH_TIME_S and advertises it in its welcome message.
export const RESEARCH_TIME_S = 120;
export const PREFETCH = { safetyMarginS: 30, minAheadM: 200, maxAheadM: 5000, sampleStepM: 40 };
export function researchTimeSeconds(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 900 ? value : RESEARCH_TIME_S;
}
export function prefetchDistanceM(speed?: number | null, researchTimeS = RESEARCH_TIME_S): number {
  if (speed == null || !Number.isFinite(speed) || speed < TRIGGER.minSpeed) return 0;
  return Math.min(PREFETCH.maxAheadM, Math.max(PREFETCH.minAheadM, speed * (researchTimeSeconds(researchTimeS) + PREFETCH.safetyMarginS)));
}
/** GPS course predicts the path. Sample all the way to the time-based horizon, including the exact endpoint. */
export function prefetchPoints(fix: Fix, researchTimeS = RESEARCH_TIME_S, stepM = PREFETCH.sampleStepM): LatLng[] {
  if ((fix.acc != null && (!Number.isFinite(fix.acc) || fix.acc > TRIGGER.maxAccM)) ||
    fix.heading == null || !Number.isFinite(fix.heading) || fix.heading < 0 || fix.heading >= 360) return [];
  const ahead = prefetchDistanceM(fix.speed, researchTimeS);
  if (!ahead) return [];
  const points: LatLng[] = [];
  const step = Number.isFinite(stepM) && stepM > 0 ? stepM : PREFETCH.sampleStepM;
  for (let d = step; d < ahead; d += step) points.push(offset(fix, fix.heading, d));
  points.push(offset(fix, fix.heading, ahead));
  return points;
}

export type TileRequest = { tileId: string; priority: "high" | "normal"; reason: "current" | "edge" | "ahead" };

/** Which tiles should exist on the phone for this fix. Caller de-dupes against what it already has/asked for. */
export function tilesWanted(fix: Fix, researchTimeS = RESEARCH_TIME_S): TileRequest[] {
  if (fix.acc != null && fix.acc > TRIGGER.maxAccM) return [];
  const out: TileRequest[] = [];
  const seen = new Set<string>();
  const add = (p: LatLng, priority: TileRequest["priority"], reason: TileRequest["reason"]) => {
    const id = tileIdAt(p.lat, p.lng);
    if (seen.has(id)) return;
    seen.add(id);
    out.push({ tileId: id, priority, reason });
  };
  add(fix, "high", "current");
  // Prepare the projected travel corridor first, so side streets do not delay blocks on the course.
  for (const p of prefetchPoints(fix, researchTimeS)) add(p, "normal", "ahead");
  // edge + corner neighbours: probe a point just past each nearby edge
  for (const h of [0, 90, 180, 270]) add(offset(fix, h, TRIGGER.edgeM), "normal", "edge");
  for (const h of [45, 135, 225, 315]) add(offset(fix, h, TRIGGER.edgeM * Math.SQRT2 * 0.8), "normal", "edge");
  return out;
}

// ---------------------------------------------------------------- simulated walk

export type Route = { name: string; points: (LatLng & { label?: string })[] };

export const COPENHAGEN_ROUTE: Route = {
  name: "Nørreport → Rosenborg → Round Tower → Strøget → Nyhavn",
  points: [
    { lat: 55.6818, lng: 12.5688, label: "Nørre Voldgade" },
    { lat: 55.6833, lng: 12.5716, label: "Nørreport St." },
    { lat: 55.6848, lng: 12.5745 },
    { lat: 55.6858, lng: 12.5773, label: "Rosenborg Castle" },
    { lat: 55.6843, lng: 12.5797, label: "King's Garden" },
    { lat: 55.6826, lng: 12.5785 },
    { lat: 55.6814, lng: 12.5757, label: "Round Tower" },
    { lat: 55.6797, lng: 12.5770 },
    { lat: 55.6786, lng: 12.5790, label: "Amagertorv" },
    { lat: 55.6795, lng: 12.5857, label: "Kongens Nytorv" },
    { lat: 55.6798, lng: 12.5905, label: "Nyhavn" },
    { lat: 55.6800, lng: 12.5935 },
  ],
};

export function routeLength(route: Route): number {
  let d = 0;
  for (let i = 1; i < route.points.length; i++) d += distanceM(route.points[i - 1], route.points[i]);
  return d;
}

/** Position `meters` along the route, with heading. */
export function pointAlong(route: Route, meters: number): { pos: LatLng; heading: number; done: boolean } {
  let left = meters;
  for (let i = 1; i < route.points.length; i++) {
    const a = route.points[i - 1];
    const b = route.points[i];
    const seg = distanceM(a, b);
    const hd = bearing(a, b);
    if (left <= seg) return { pos: offset(a, hd, left), heading: hd, done: false };
    left -= seg;
  }
  const n = route.points.length;
  return { pos: route.points[n - 1], heading: bearing(route.points[n - 2], route.points[n - 1]), done: true };
}

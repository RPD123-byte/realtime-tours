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

export function tileBounds(tileId: string): Bounds {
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
  aheadM: [80, 160], // heading prefetch: request tiles this far ahead when moving
  maxAccM: 50, // ignore jittery fixes
  minSpeed: 0.4, // m/s; below this we don't trust heading
};

export type TileRequest = { tileId: string; priority: "high" | "normal"; reason: "current" | "edge" | "ahead" };

/** Which tiles should exist on the phone for this fix. Caller de-dupes against what it already has/asked for. */
export function tilesWanted(fix: Fix): TileRequest[] {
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
  // edge + corner neighbours: probe a point just past each nearby edge
  for (const h of [0, 90, 180, 270]) add(offset(fix, h, TRIGGER.edgeM), "normal", "edge");
  for (const h of [45, 135, 225, 315]) add(offset(fix, h, TRIGGER.edgeM * Math.SQRT2 * 0.8), "normal", "edge");
  if (fix.heading != null && fix.heading >= 0 && (fix.speed ?? 0) >= TRIGGER.minSpeed) {
    for (const d of TRIGGER.aheadM) add(offset(fix, fix.heading, d), "normal", "ahead");
  }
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

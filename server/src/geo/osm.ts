import { inBounds, type Bounds } from "@shared/geo";
import type { Icon } from "@shared/types";

export const UA = "realtime-tours/0.1 (personal prototype)";

export type OsmPlace = {
  id: string; // osm:node/123
  name: string;
  lat: number;
  lng: number;
  tags: Record<string, string>;
  kind: string; // e.g. tourism=museum
  icon: Icon;
  score: number;
};

export type RawOsm = { id: string; lat: number; lng: number; tags: Record<string, string> };

const ENDPOINTS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
];

export function query(b: Bounds) {
  const bb = `${b.south},${b.west},${b.north},${b.east}`;
  return `[out:json][timeout:20];
(
  nwr["name"]["tourism"](${bb});
  nwr["name"]["historic"](${bb});
  nwr["name"]["amenity"](${bb});
  nwr["name"]["leisure"](${bb});
  nwr["name"]["shop"](${bb});
  nwr["name"]["office"](${bb});
  nwr["name"]["craft"](${bb});
  nwr["name"]["building"](${bb});
  nwr["name"]["man_made"](${bb});
  nwr["name"]["wikidata"](${bb});
);
out center tags;`;
}

function classify(t: Record<string, string>): { kind: string; icon: Icon; score: number } {
  let score = 0;
  if (t.wikidata) score += 4;
  if (t.wikipedia) score += 2;
  if (t.tourism === "attraction" || t.tourism === "museum" || t.tourism === "gallery") score += 3;
  if (t.historic) score += 2;
  if (t.heritage) score += 1;
  if (t.brand || t["brand:wikidata"]) score -= 4;
  if (t.amenity === "restaurant" || t.amenity === "cafe" || t.amenity === "bar") score += 1;
  if (t.tourism === "hotel" || t.tourism === "hostel" || t.tourism === "information") score -= 2;
  if (t.highway || t.railway || t.public_transport) score -= 3;

  const kind =
    (t.tourism && `tourism=${t.tourism}`) ||
    (t.historic && `historic=${t.historic}`) ||
    (t.amenity && `amenity=${t.amenity}`) ||
    (t.leisure && `leisure=${t.leisure}`) ||
    (t.shop && `shop=${t.shop}`) ||
    (t.building && `building=${t.building}`) ||
    (t.man_made && `man_made=${t.man_made}`) ||
    "place";

  const icon: Icon =
    t.historic === "castle" || t.building === "castle" || t.building === "palace"
      ? "castle"
      : t.man_made === "tower" || t.man_made === "observatory" || t.building === "tower" || t.tower
        ? "tower"
        : t.tourism === "museum"
          ? "museum"
          : t.tourism === "gallery" || t.tourism === "artwork" || t.amenity === "arts_centre"
            ? "art"
            : t.amenity === "place_of_worship" || t.building === "church" || t.building === "cathedral"
              ? "church"
              : t.leisure === "park" || t.leisure === "garden"
                ? "park"
                : t.amenity === "cafe"
                  ? "coffee"
                  : t.amenity === "bar" || t.amenity === "pub" || t.amenity === "biergarten"
                    ? "bar"
                    : t.amenity === "restaurant" || t.amenity === "ice_cream" || t.shop === "bakery" || t.shop === "pastry" || t.shop === "chocolate"
                      ? "food"
                      : t.shop
                        ? "shop"
                        : t.historic === "memorial" || t.historic === "monument"
                          ? "monument"
                          : t.amenity === "theatre" || t.amenity === "cinema"
                            ? "theatre"
                            : t.amenity === "library"
                              ? "library"
                              : t.amenity === "marketplace" || t.place === "square"
                                ? "square"
                                : t.harbour || t.seamark || t.leisure === "marina"
                                  ? "anchor"
                                  : "pin";
  return { kind, icon, score };
}

export function toPlace(r: RawOsm): OsmPlace {
  return { id: r.id, name: r.tags["name:en"] || r.tags.name, lat: r.lat, lng: r.lng, tags: r.tags, ...classify(r.tags) };
}

type OverpassElement = {
  type: string;
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
};

async function overpassOnce(url: string, q: string, timeoutMs: number): Promise<RawOsm[]> {
  const res = await fetch(url, {
    method: "POST",
    body: "data=" + encodeURIComponent(q),
    headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": UA },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
  const json = (await res.json()) as { elements: OverpassElement[] };
  return json.elements
    .map((e) => ({
      id: `osm:${e.type}/${e.id}`,
      lat: e.lat ?? e.center?.lat,
      lng: e.lon ?? e.center?.lon,
      tags: e.tags ?? {},
    }))
    .filter((e): e is RawOsm => e.lat != null && e.lng != null && Boolean(e.tags.name));
}

/** Raw Overpass fetch for a bounding box. Races all mirrors, retries with backoff. */
export async function fetchOsmArea(b: Bounds): Promise<RawOsm[]> {
  const q = query(b);
  let lastErr: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await Promise.any(ENDPOINTS.map((u) => overpassOnce(u, q, 35_000)));
    } catch (err) {
      lastErr = err instanceof AggregateError ? err.errors.map(String).join("; ") : err;
      await Bun.sleep(1500 * 2 ** attempt);
    }
  }
  throw new Error(`overpass failed: ${String(lastErr)}`);
}

/** Places inside one tile, from raw area data, de-duplicated and ranked. */
export function placesInTile(raw: RawOsm[], b: Bounds): OsmPlace[] {
  const out: OsmPlace[] = [];
  const seenIds = new Set<string>();
  for (const r of raw) {
    if (!inBounds(r, b, 15)) continue;
    if (seenIds.has(r.id)) continue;
    seenIds.add(r.id);
    out.push(toPlace(r));
  }
  return out.sort((a, b) => b.score - a.score);
}

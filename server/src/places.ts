import { tileBounds, tileCenter, tileIdAt, type Bounds } from "../../shared/geo";
import { areaFetched, rawInBounds, saveArea } from "./db";
import { fetchOsmArea, placesInTile, UA, type RawOsm, type OsmPlace } from "./osm";

const AREA_TILES = 5; // 5×5 tiles ≈ 1 km × 1 km per Overpass call
const pending = new Map<string, Promise<void>>();
const retryAfter = new Map<string, number>();

function areaOf(tileId: string) {
  if (tileId.startsWith("block-")) { const c = tileCenter(tileId); tileId = tileIdAt(c.lat, c.lng); }
  const [ix, iy] = tileId.split(":").map(Number);
  const ax = Math.floor(ix / AREA_TILES), ay = Math.floor(iy / AREA_TILES);
  const sw = tileBounds(`${ax * AREA_TILES}:${ay * AREA_TILES}`);
  const ne = tileBounds(`${ax * AREA_TILES + AREA_TILES - 1}:${ay * AREA_TILES + AREA_TILES - 1}`);
  // rows have slightly different lng steps; pad a little so no tile edge falls outside the area
  const bounds: Bounds = { south: sw.south, west: Math.min(sw.west, ne.west) - 0.0005, north: ne.north, east: Math.max(sw.east, ne.east) + 0.0005 };
  return { areaId: `all-venues-v2:${ax}:${ay}`, bounds };
}

export async function ensureArea(tileId: string) {
  const { areaId, bounds } = areaOf(tileId);
  if (areaFetched(areaId)) return { areaId, cached: true };
  if ((retryAfter.get(areaId) ?? 0) > Date.now()) throw new Error("Place source is temporarily unavailable; retrying shortly");
  if (!pending.has(areaId)) {
    pending.set(areaId, (async () => {
      const raw = await fetchOsmArea(bounds);
      saveArea(areaId, raw);
      retryAfter.delete(areaId);
      console.log(`osm area ${areaId}: ${raw.length} named features cached`);
    })().catch((error) => { retryAfter.set(areaId, Date.now() + 60_000); throw error; }).finally(() => pending.delete(areaId)));
  }
  await pending.get(areaId);
  return { areaId, cached: false };
}

/** Wikipedia supplies geolocated landmarks if the public Overpass servers are unavailable. */
async function wikipediaPlaces(b: Bounds): Promise<RawOsm[]> {
  const lat = (b.south + b.north) / 2, lng = (b.west + b.east) / 2;
  const url = new URL("https://en.wikipedia.org/w/api.php");
  url.search = new URLSearchParams({ action: "query", format: "json", list: "geosearch",
    gscoord: `${lat}|${lng}`, gsradius: "250", gslimit: "50", gsnamespace: "0" }).toString();
  const response = await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error(`Wikipedia geosearch ${response.status}`);
  const result = await response.json() as { query?: { geosearch?: {pageid: number;title:string;lat:number;lon:number}[] } };
  if (!result.query?.geosearch) throw new Error("Wikipedia geosearch unavailable");
  return result.query.geosearch.map((p) => ({ id: `wiki:en:${p.pageid}`, lat: p.lat, lng: p.lon,
    tags: { name: p.title, wikipedia: `en:${p.title}`, tourism: "attraction" } }));
}

/** Search local coordinates first, even when a neighbouring area supplied those places. */
export async function placesForTile(tileId: string): Promise<{ places: OsmPlace[]; areaCached: boolean; complete: boolean }> {
  const b = tileBounds(tileId);
  const cached = placesInTile(rawInBounds(b), b);
  if (cached.length && areaFetched(areaOf(tileId).areaId)) {
    // Refresh missing/expired area coverage without holding an already useful guide hostage.
    void ensureArea(tileId).catch(() => {});
    return { places: cached, areaCached: true, complete: true };
  }
  const fromOverpass = ensureArea(tileId).then(({ cached }) => ({ places: placesInTile(rawInBounds(b), b), areaCached: cached, complete: true }));
  const fromWikipedia = (async () => {
    await Bun.sleep(2000); // let a healthy Overpass cache/fetch answer first
    // Old narrow discovery is still useful if Overpass is unavailable, but refresh it first.
    if (cached.length) return { places: cached, areaCached: false, complete: false };
    const raw = await wikipediaPlaces(b);
    const places = placesInTile(raw, b);
    if (!places.length) throw new Error("No Wikipedia landmarks inside this tile");
    saveArea(`wiki:${tileId}`, raw, false); // partial fallback is never marked as complete OSM coverage
    return { places, areaCached: false, complete: false };
  })();
  try { return await Promise.any([fromOverpass, fromWikipedia]); }
  catch { throw new Error("Place sources are temporarily unavailable. Saved guides still work; retrying shortly."); }
}

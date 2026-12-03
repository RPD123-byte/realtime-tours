import { tileBounds, tileCenter, tileIdAt, type Bounds } from "@shared/geo";
import { fetchOsmArea as defaultFetchOsmArea, type RawOsm } from "./osm";

const AREA_TILES = 5; // 5×5 tiles ≈ 1 km × 1 km per Overpass call
const pending = new Map<string, Promise<void>>();
const retryAfter = new Map<string, number>();

export interface PlacesStore {
  areaFetched(areaId: string): boolean;
  rawInBounds(b: Bounds): RawOsm[];
  saveArea(areaId: string, raw: RawOsm[], complete?: boolean): void;
}

export interface PlacesOptions {
  store: PlacesStore;
  fetchOsmArea?: (b: Bounds) => Promise<RawOsm[]>;
}

function areaOf(tileId: string) {
  if (tileId.startsWith("block-")) {
    const c = tileCenter(tileId);
    tileId = tileIdAt(c.lat, c.lng);
  }
  const [ix, iy] = tileId.split(":").map(Number);
  const ax = Math.floor(ix / AREA_TILES);
  const ay = Math.floor(iy / AREA_TILES);
  const sw = tileBounds(`${ax * AREA_TILES}:${ay * AREA_TILES}`);
  const ne = tileBounds(`${ax * AREA_TILES + AREA_TILES - 1}:${ay * AREA_TILES + AREA_TILES - 1}`);
  const bounds: Bounds = {
    south: sw.south,
    west: Math.min(sw.west, ne.west) - 0.0005,
    north: ne.north,
    east: Math.max(sw.east, ne.east) + 0.0005,
  };
  return { areaId: `all-venues-v2:${ax}:${ay}`, bounds };
}

/** Fetches and caches raw OSM features for the 1 km area so Apple Maps places can borrow Wikidata/Wikipedia links. */
export async function ensureArea(tileId: string, opts: Pick<PlacesOptions, "store" | "fetchOsmArea">) {
  const fetchOsmArea = opts.fetchOsmArea ?? defaultFetchOsmArea;
  const { areaId, bounds } = areaOf(tileId);
  if (opts.store.areaFetched(areaId)) return { areaId, cached: true };
  if ((retryAfter.get(areaId) ?? 0) > Date.now()) {
    throw new Error("OSM area cache is temporarily unavailable; retrying shortly");
  }
  if (!pending.has(areaId)) {
    pending.set(
      areaId,
      (async () => {
        const raw = await fetchOsmArea(bounds);
        opts.store.saveArea(areaId, raw);
        retryAfter.delete(areaId);
        console.log(`osm area ${areaId}: ${raw.length} named features cached`);
      })()
        .catch((error) => {
          retryAfter.set(areaId, Date.now() + 60_000);
          throw error;
        })
        .finally(() => pending.delete(areaId)),
    );
  }
  await pending.get(areaId);
  return { areaId, cached: false };
}

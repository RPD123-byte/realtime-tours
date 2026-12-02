// bun run prewarm [lat lng]  -> caches OSM for the 1 km areas around a point (default: central Copenhagen route)
import { tileIdAt } from "@shared/geo";
import { COPENHAGEN_ROUTE } from "./route";
import { ensureArea } from "../src/geo/places";
import { TourStore } from "../src/storage/db";

const store = new TourStore();
try {
  const pts = process.argv[2] ? [{ lat: Number(process.argv[2]), lng: Number(process.argv[3]) }] : COPENHAGEN_ROUTE.points;
  const tiles = [...new Set(pts.map((p) => tileIdAt(p.lat, p.lng)))];
  for (const t of tiles) {
    const t0 = Date.now();
    const r = await ensureArea(t, { store });
    console.log(`tile ${t} area ${r.areaId} ${r.cached ? "cached" : "fetched"} ${Date.now() - t0} ms`);
  }
} finally {
  store.close();
}

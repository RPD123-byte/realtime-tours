// bun run prewarm [lat lng]  -> caches OSM for the 1 km areas around a point (default: central Copenhagen route)
import { COPENHAGEN_ROUTE, tileIdAt } from "../../shared/geo";
import { ensureArea } from "./places";
const pts = process.argv[2] ? [{ lat: Number(process.argv[2]), lng: Number(process.argv[3]) }] : COPENHAGEN_ROUTE.points;
const tiles = [...new Set(pts.map((p) => tileIdAt(p.lat, p.lng)))];
for (const t of tiles) { const t0 = Date.now(); const r = await ensureArea(t); console.log(`tile ${t} area ${r.areaId} ${r.cached ? "cached" : "fetched"} ${Date.now() - t0} ms`); }

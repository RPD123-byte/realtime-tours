import { existsSync, mkdirSync } from "node:fs";
// Experiment: every place narrated in one block's story, with its Apple Look Around image,
// distance and walking time, all updated together from one position. Not part of the app.
import { Database } from "bun:sqlite";
import { lookAround } from "../../server/src/lookaround";
import { walkingRoute } from "../../server/src/directions";

const db = new Database(new URL("../../server/data/tours.sqlite", import.meta.url).pathname, { readonly: true });
const page = new URL("./index.html", import.meta.url).pathname;
const cache = new URL("./.cache/", import.meta.url).pathname;
mkdirSync(cache, { recursive: true });
const coordSrc = new URL("./lookaround-coord.swift", import.meta.url).pathname, coordBin = `${cache}lookaround-coord`;
let built: Promise<void> | undefined;
async function buildCoord() {
  if (existsSync(coordBin)) return;
  const p = Bun.spawn(["xcrun", "swiftc", "-parse-as-library", "-swift-version", "6", "-target", "arm64-apple-macos26.0", coordSrc, "-o", coordBin]);
  if (await p.exited !== 0) throw new Error("coord helper failed to compile");
}
const PORT = Number(process.env.PORT || 8790);

type Narrated = { id: string; appleId: string | null; name: string; lat: number; lng: number; category: string; line: string };

function narrated(tile: string) {
  const row = db.query("select guide_json from tiles where tile_id = ? and status = 'ready'").get(tile) as { guide_json: string } | null;
  if (!row) return null;
  const g = JSON.parse(row.guide_json);
  const byId = new Map<string, any>(g.places.map((p: any) => [p.id, p]));
  const seen = new Map<string, Narrated>();
  for (const s of g.story ?? []) {
    const p = byId.get(s.place_id);
    if (!p || seen.has(p.id)) continue;
    const m = /^apple:(I[0-9A-F]+)$/.exec(p.id);
    seen.set(p.id, { id: p.id, appleId: m ? m[1] : null, name: p.name, lat: p.lat, lng: p.lng, category: p.category, line: s.text });
  }
  return { tile, summary: g.summary, area: g.area, places: [...seen.values()] };
}

Bun.serve({
  port: PORT,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/") return new Response(Bun.file(page), { headers: { "Content-Type": "text/html" } });
    if (url.pathname === "/api/blocks")
      return Response.json(db.query(`select tile_id, json_extract(guide_json,'$.summary') summary,
        json_array_length(guide_json,'$.story') parts from tiles where status='ready' and tile_id like 'apple/block-%'
        and json_array_length(guide_json,'$.story') > 0 order by parts desc limit 40`).all());
    if (url.pathname === "/api/block") {
      const b = narrated(url.searchParams.get("tile") || "");
      return b ? Response.json(b) : new Response("no such ready block", { status: 404 });
    }
    const img = url.pathname.match(/^\/img\/(I[0-9A-F]{6,64})\.jpg$/);
    if (img) {
      const t0 = Date.now();
      const file = await lookAround(img[1]);
      console.log(`lookaround ${img[1]} ${file ? "ok" : "none"} ${Date.now() - t0} ms`);
      return file ? new Response(Bun.file(file), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "max-age=86400" } })
        : new Response("no look around", { status: 404 });
    }
    if (url.pathname === "/img/coord") {
      // streets narrated without an Apple place id: Look Around at the coordinate instead
      const lat = Number(url.searchParams.get("lat")), lng = Number(url.searchParams.get("lng"));
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return new Response("bad", { status: 400 });
      const file = `${cache}${lat.toFixed(6)}_${lng.toFixed(6)}.jpg`;
      if (!existsSync(file)) {
        await (built ??= buildCoord());
        const t0 = Date.now();
        const code = await Bun.spawn([coordBin, String(lat), String(lng), file]).exited;
        console.log(`lookaround coord ${lat},${lng} exit ${code} ${Date.now() - t0} ms`);
        if (code !== 0) return new Response("no look around", { status: 404 });
      }
      return new Response(Bun.file(file), { headers: { "Content-Type": "image/jpeg" } });
    }
    if (url.pathname === "/api/route") {
      // Apple Maps walking distance for one place; the page asks for these sparingly.
      const n = (k: string) => Number(url.searchParams.get(k));
      const t0 = Date.now();
      const steps = await walkingRoute({ lat: n("flat"), lng: n("flng") }, { lat: n("tlat"), lng: n("tlng") });
      if (!steps) return Response.json({ ok: false, ms: Date.now() - t0 });
      return Response.json({ ok: true, metres: steps.reduce((s, x) => s + x.distance_m, 0), ms: Date.now() - t0 });
    }
    return new Response("not found", { status: 404 });
  },
});
console.log(`street-view experiment on http://127.0.0.1:${PORT}`);

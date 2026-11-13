import { strict as assert } from "node:assert";
import { writeFileSync } from "node:fs";
import { inBounds, tileBounds } from "../app/shared/geo";

const token = process.env.TOURS_TOKEN;
assert(token, "Run with --env-file=server/.env");
const tile = process.argv[2] ?? "3946:30994";
const bounds = tileBounds(tile);
const started = Date.now();
const result = await new Promise<{ count: number; fullMs: number; quickMs: number }>((resolve, reject) => {
  const ws = new WebSocket("ws://127.0.0.1:8787/ws");
  let quickMs = 0;
  let firstIds: Set<string> | undefined;
  const timeout = setTimeout(() => fail(new Error("Apple full guide timed out")), 10 * 60_000);
  function fail(error: unknown) { clearTimeout(timeout); ws.close(); reject(error); }
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", device_id: "apple-live-smoke", token, map_source: "apple", tile_id: tile }));
  ws.onmessage = ({ data }) => {
    try {
      const m = JSON.parse(String(data));
      if (m.t === "tile_status" && m.state === "failed") return fail(new Error(m.detail));
      if (m.t !== "tile_ready") return;
      assert.equal(m.tile_id, tile);
      assert.equal(m.guide.tile_id, tile);
      assert.equal(m.guide.place_source, "apple");
      assert(m.guide.places.length > 0);
      for (const p of m.guide.places) {
        assert(p.id.startsWith("apple:"));
        assert(inBounds(p, bounds, 16));
        assert(p.sources.some((url: string) => url.startsWith("https://maps.apple.com/")));
      }
      const ids = new Set<string>(m.guide.places.map((p: any) => p.id));
      firstIds ??= ids;
      assert.deepEqual(ids, firstIds);
      const ms = Date.now() - started;
      console.log(JSON.stringify({ tile, source: m.guide.place_source, draft: m.guide.draft, count: ids.size, ms }));
      writeFileSync("/tmp/realtime-tours-apple-live-guide.json", JSON.stringify(m.guide, null, 2));
      if (m.guide.draft) quickMs ||= ms;
      else {
        assert.equal(new Set(m.guide.blocks.find((b: any) => b.type === "map").place_ids).size, ids.size);
        clearTimeout(timeout); ws.close(); resolve({ count: ids.size, quickMs, fullMs: ms });
      }
    } catch (error) { fail(error); }
  };
  ws.onerror = () => fail(new Error("Apple WebSocket verification failed"));
});
console.log(JSON.stringify({ verified: true, ...result }));

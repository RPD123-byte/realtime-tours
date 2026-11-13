import { strict as assert } from "node:assert";
import { placesForTile } from "../server/src/places";
import { GUIDE_VERSION } from "../app/shared/types";

const token = process.env.TOURS_TOKEN;
assert(token, "Run with --env-file=server/.env");
const tile = process.argv[2] ?? "3945:30992";
const expected = await placesForTile(tile);
assert(expected.complete, "Need fresh, complete OSM area coverage for this check");
const ids = new Set(expected.places.map((p) => p.id));
const start = Date.now();
console.log(JSON.stringify({ tile, expected: ids.size }));
async function phone(device: string) {
  return await new Promise<{ quick: number; full: number; count: number; generated: number }>((resolve, reject) => {
    const ws = new WebSocket("ws://127.0.0.1:8787/ws");
    let quick = 0;
    const timer = setTimeout(() => { ws.close(); reject(new Error("Exhaustive guide timed out")); }, 15 * 60_000);
    const fail = (error: unknown) => { clearTimeout(timer); ws.close(); reject(error); };
    ws.onopen = () => ws.send(JSON.stringify({ t: "hello", device_id: device, token, tile_id: tile }));
    ws.onmessage = ({ data }) => {
      try {
        const msg = JSON.parse(String(data));
        if (msg.t === "tile_status" && msg.state === "failed") return fail(new Error(msg.detail));
        if (msg.t !== "tile_ready") return;
        const guide = msg.guide;
        assert.equal(guide.content_version, GUIDE_VERSION);
        assert.equal(guide.discovery_complete, true);
        assert.deepEqual(new Set(guide.places.map((p: any) => p.id)), ids);
        assert.equal(guide.places.length, ids.size);
        if (guide.draft) {
          quick ||= Date.now() - start;
          console.log(JSON.stringify({ device, quick, count: guide.places.length }));
        } else {
          const map = guide.blocks.find((b: any) => b.type === "map");
          assert.deepEqual(new Set(map.place_ids), ids);
          const cards = new Set(guide.blocks.flatMap((b: any) => b.type === "carousel" ? b.place_ids : []));
          assert.deepEqual(cards, ids);
          clearTimeout(timer); ws.close();
          resolve({ quick, full: Date.now() - start, count: ids.size, generated: guide.generated_ms });
        }
      } catch (error) { fail(error); }
    };
    ws.onerror = () => fail(new Error("WebSocket error"));
  });
}
const [a, b] = await Promise.all([phone("exhaustive-a"), phone("exhaustive-b")]);
assert.equal(a.generated, b.generated);
console.log(JSON.stringify({ verified: true, tile, a, b }));

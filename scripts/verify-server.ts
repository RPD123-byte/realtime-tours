import { Database } from "bun:sqlite";
import { strict as assert } from "node:assert";
const token = process.env.TOURS_TOKEN;
if (!token) throw new Error("Run with bun --env-file=server/.env scripts/verify-server.ts");
const db = new Database(new URL("../server/data/tours.sqlite", import.meta.url).pathname, { readonly: true });
const row = db.query("SELECT tile_id FROM tiles WHERE status = 'ready' AND guide_json IS NOT NULL AND json_extract(guide_json, '$.content_version')=2 AND COALESCE(json_extract(guide_json, '$.discovery_complete'),1)=1 ORDER BY updated_at DESC LIMIT 1").get() as { tile_id: string };
assert(row, "Need a cached guide for the smoke test");
const tileId = row.tile_id.replace(/^apple\//, "");
const mapSource = row.tile_id.startsWith("apple/") ? "apple" : "osm";
const bases = ["ws://127.0.0.1:8787/ws", "wss://unfraternal-nonpaternally-amina.ngrok-free.dev/ws"];
async function phone(url: string, id: string, password = token) {
  const started = Date.now();
  return await new Promise<number>((resolve, reject) => {
    const socket = new WebSocket(url);
    const timer = setTimeout(() => { socket.close(); reject(new Error(`${id}: timed out`)); }, 15_000);
    socket.onopen = () => {
      socket.send("null"); // malformed payload must not break the connection/server
      socket.send(JSON.stringify({ t: "hello", device_id: id, token: password, map_source: mapSource, tile_id: tileId }));
    };
    socket.onmessage = event => {
      const message = JSON.parse(String(event.data));
      if (message.t === "tile_ready") {
        try { assert.equal(message.tile_id, tileId); assert(message.guide.places); }
        catch (e) { clearTimeout(timer); socket.close(); reject(e); return; }
        clearTimeout(timer); socket.close(); resolve(Date.now() - started);
      }
    };
    socket.onclose = event => {
      if (password !== token) { clearTimeout(timer); assert.equal(event.code, 4001); resolve(Date.now() - started); }
    };
    socket.onerror = () => { clearTimeout(timer); socket.close(); reject(new Error(`${id}: socket error`)); };
  });
}
for (const url of bases) {
  const times = await Promise.all([phone(url, "smoke-a"), phone(url, "smoke-b")]);
  await phone(url, "smoke-denied", "invalid-token");
  const http = url.replace(/^ws/, "http").replace(/\/ws$/, "");
  assert.equal((await fetch(`${http}/health`)).status, 200);
  assert.equal((await fetch(`${http}/api/status`)).status, 404);
  console.log(`${http}: two independent phones received the cached guide in ${times.join('/')} ms; invalid auth rejected; malformed message handled; private status protected`);
}

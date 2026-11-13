import type { ClientMsg, ServerMsg } from "../../shared/types";
import { tileIdAt } from "../../shared/geo";
import { getTile, placesNear, recentTiles, stats } from "./db";
import { lookAround } from "./lookaround";
import { requestPlaces } from "./lazy";
import { parseTileKey, providerFor, SERVER_DEFAULT, tileKey } from "./providers";
import type { ProviderId } from "../../shared/providers";
import { queueInfo, requestTile, unsubscribeAll, type Listener } from "./pipeline";

const PORT = Number(process.env.PORT || 8787);
const TOKEN = process.env.TOURS_TOKEN;
if (!TOKEN) throw new Error("TOURS_TOKEN missing (see server/.env)");

type Session = { deviceId?: string; provider: ProviderId; authed: boolean; listener: Listener; lastFix?: any; connectedAt: number; requests: number };
type WS = import("bun").ServerWebSocket<Session>;
const sessions = new Set<WS>();

function send(ws: WS, msg: ServerMsg) {
  ws.send(JSON.stringify(msg));
}

const server = Bun.serve<Session, {}>({
  port: PORT,
  fetch(req, srv) {
    const url = new URL(req.url);
    if (url.pathname === "/ws") {
      const ok = srv.upgrade(req, { data: { authed: false, provider: SERVER_DEFAULT, connectedAt: Date.now(), requests: 0 } as Session });
      return ok ? undefined : new Response("upgrade failed", { status: 400 });
    }
    if (url.pathname === "/health") return Response.json({ ok: true });
    // debug endpoints require the token too: they expose device locations
    if (url.searchParams.get("token") !== TOKEN) return new Response("not found", { status: 404 });
    const img = url.pathname.match(/^\/img\/apple\/([A-Za-z0-9]{6,64})\.jpg$/);
    if (img) return lookAround(img[1]).then((file) => file
      ? new Response(Bun.file(file), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=2592000" } })
      : new Response("no look around", { status: 404 }));
    if (url.pathname === "/api/status")
      return Response.json({
        queue: queueInfo(), tiles: stats(), recent: recentTiles(),
        devices: [...sessions].map((s) => ({ device: s.data.deviceId, lastFix: s.data.lastFix, requests: s.data.requests, since: s.data.connectedAt })),
      });
    if (url.pathname.startsWith("/api/tile/")) return Response.json(getTile(decodeURIComponent(url.pathname.slice(10))));
    if (url.pathname === "/api/near") {
      const lat = Number(url.searchParams.get("lat")), lng = Number(url.searchParams.get("lng"));
      return Response.json({ tile: tileIdAt(lat, lng), places: placesNear(lat, lng, Number(url.searchParams.get("r") || 150)) });
    }
    return new Response("not found", { status: 404 });
  },
  websocket: {
    idleTimeout: 120,
    maxPayloadLength: 16 * 1024,
    open(ws) {
      // the phone only knows grid ids; the provider prefix stays on the server
      ws.data.listener = (m) => send(ws, "tile_id" in m ? { ...m, tile_id: parseTileKey(m.tile_id).gridId } : m);
      sessions.add(ws);
    },
    message(ws, raw) {
      let msg: ClientMsg;
      try { msg = JSON.parse(String(raw)); } catch { return send(ws, { t: "error", message: "bad json" }); }
      if (!msg || typeof msg !== "object" || typeof msg.t !== "string") return send(ws, { t: "error", message: "invalid message" });
      if (msg.t === "hello") {
        if (msg.token !== TOKEN) { send(ws, { t: "error", message: "bad token" }); return ws.close(4001, "bad token"); }
        if (typeof msg.device_id !== "string" || !msg.device_id.length || msg.device_id.length > 128)
          return ws.close(4001, "invalid device id");
        ws.data.authed = true;
        ws.data.deviceId = msg.device_id;
        ws.data.provider = providerFor(msg.map_source); // older Android builds send "osm"; no field = server default (Apple Maps)
        send(ws, { t: "welcome", device_id: msg.device_id, server_time: Date.now() });
        console.log(`device ${msg.device_id} connected (${sessions.size} open)`);
        if (typeof msg.tile_id === "string" && /^-?\d{1,8}:-?\d{1,8}$/.test(msg.tile_id)) requestTile(tileKey(ws.data.provider, msg.tile_id), "high", ws.data.listener);
        return;
      }
      if (!ws.data.authed) return ws.close(4001, "hello first");
      if (msg.t === "fix") {
        if (Number.isFinite(msg.lat) && Number.isFinite(msg.lng) && Math.abs(msg.lat) <= 90 && Math.abs(msg.lng) <= 180 && Number.isFinite(msg.ts)) ws.data.lastFix = msg;
        return;
      }
      if (msg.t === "place_request" && typeof msg.tile_id === "string" && /^-?\d{1,8}:-?\d{1,8}$/.test(msg.tile_id)
        && Array.isArray(msg.place_ids) && msg.place_ids.length <= 20 && msg.place_ids.every((id) => typeof id === "string" && id.length <= 200)) {
        requestPlaces(tileKey(ws.data.provider, msg.tile_id), msg.place_ids, ws.data.listener);
        return;
      }
      if (msg.t === "tile_request" && typeof msg.tile_id === "string" && /^-?\d{1,8}:-?\d{1,8}$/.test(msg.tile_id)) {
        ws.data.requests++;
        requestTile(tileKey(ws.data.provider, msg.tile_id), msg.priority === "high" ? "high" : "normal", ws.data.listener);
      }
    },
    close(ws) {
      unsubscribeAll(ws.data.listener);
      sessions.delete(ws);
      if (ws.data.deviceId) console.log(`device ${ws.data.deviceId} disconnected`);
    },
  },
});

console.log(`realtime-tours server on :${server.port}  (ws path /ws)`);

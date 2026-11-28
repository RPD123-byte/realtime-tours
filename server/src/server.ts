import { MAX_RESEARCH_PLAN } from "../../shared/researchPlan";
import { ensureStreetAreas, ensureStreetCorridor } from "./areas";
import { withFootprints } from "./buildings";
import { isNew, noteHeld, type Held } from "./dedupe";
import { getArea } from "../../shared/areas";
import { audit, captureConsole } from "./audit";
captureConsole();
import type { ClientMsg, ServerMsg } from "../../shared/types";
import { tileIdAt, researchTimeSeconds } from "../../shared/geo";
import { getTile, hasSpeech, placesNear, readyGuides, recentTiles, stats } from "./db";
import { lookAround } from "./lookaround";
import { parseTileKey, providerFor, SERVER_DEFAULT, tileKey } from "./providers";
import type { ProviderId } from "../../shared/providers";
import { needsWork, queueInfo, requestTile, replaceTilePlan, unsubscribeAll, type Listener } from "./pipeline";
import { allowImage, allowNewTile, allowRoute, allowSpeech, allowSpeechRender, clientIp, isLocal } from "./limits";
import { renderAhead, renderCuesAhead, renderGuideAhead, speech, speechKey, speechQueue } from "./speech";
import { partSentences, SPEECH_BATCH, SPEECH_MAX_CHARS, SPEECH_VOICE } from "../../shared/speech";
import { walkingRoute } from "./directions";

const PORT = Number(process.env.PORT || 8787);
const researchTimeS = researchTimeSeconds(Number(process.env.RESEARCH_TIME_S));

type Session = { ip: string; deviceId?: string; provider: ProviderId; authed: boolean; planMode?: boolean; listener: Listener; lastFix?: any; connectedAt: number; requests: number; sentAreas?: Set<string>;
  } & Held;
type WS = import("bun").ServerWebSocket<Session>;
const sessions = new Set<WS>();

function send(ws: WS, msg: ServerMsg) {
  if (msg.t === "tile_ready" && msg.guide) {
    msg = { ...msg, guide: withFootprints(msg.guide) }; // walls, for directions and relevance
    if (!isNew(ws.data, msg)) return;
  } else if (!isNew(ws.data, msg)) return;
  // a block a phone may walk into: its narration is rendered ahead, so the audio is ready before it's needed
  if (msg.t === "tile_ready" && !msg.guide.draft) renderGuideAhead(msg.guide);
  else if (msg.t === "story_part") renderAhead(partSentences(msg.part.text));
  audit("socket.send", { session: ws.data.connectedAt, device: ws.data.deviceId, provider: ws.data.provider, fix: ws.data.lastFix, message: msg });
  ws.send(JSON.stringify(msg));
}

/** A block for this phone: written ones always; a new one only within this client's and the server's budget. */
function validTile(id: unknown): id is string {
  return typeof id === "string" && (/^-?\d{1,8}:-?\d{1,8}$/.test(id) || (/^block-[a-f0-9]{16}$/.test(id) && !!getArea(id)));
}
function ask(ws: WS, gridTile: string, priority: "high" | "normal") {
  const key = tileKey(ws.data.provider, gridTile);
  if (needsWork(key) && !allowNewTile(ws.data.ip)) {
    console.log(`limit: ${ws.data.ip} (${ws.data.deviceId}) over its new-block budget, ${gridTile} refused`);
    return send(ws, { t: "tile_status", tile_id: gridTile, state: "failed", detail: "busy" }); // the phone asks again in 30 s
  }
  requestTile(key, priority, ws.data.listener);
}

const server = Bun.serve<Session, {}>({
  port: PORT,
  fetch(req, srv) {
    const url = new URL(req.url);
    const socketIp = srv.requestIP(req)?.address;
    const ip = clientIp(req, socketIp);
    if (url.pathname === "/ws") {
      const ok = srv.upgrade(req, { data: { ip, authed: false, provider: SERVER_DEFAULT, connectedAt: Date.now(), requests: 0 } as Session });
      return ok ? undefined : new Response("upgrade failed", { status: 400 });
    }
    if (url.pathname === "/api/telemetry" && req.method === "POST") {
      return (async () => {
        const reader = req.body?.getReader();
        if (!reader) return new Response("missing body", { status: 400 });
        const chunks: Uint8Array[] = []; let size = 0;
        while (true) {
          const { done, value } = await reader.read(); if (done) break;
          size += value.length;
          if (size > 1024 * 1024) { await reader.cancel(); return new Response("too large", { status: 413 }); }
          chunks.push(value);
        }
        try {
          const body = JSON.parse(await new Response(Buffer.concat(chunks)).text());
          if (typeof body.device !== "string" || !Array.isArray(body.events) || body.events.length > 100)
            return new Response("invalid batch", { status: 400 });
          audit("client.batch", body);
          return Response.json({ ok: true });
        } catch { return new Response("telemetry not saved", { status: 500 }); }
      })();
    }
    if (url.pathname === "/health") return Response.json({ ok: true });
    // Narration audio rendered on this Mac (speech.ts): kept sentences are sent at once, the rest rendered first.
    if (url.pathname === "/api/speech" && req.method === "POST") {
      if (!allowSpeech(ip)) return new Response("too many", { status: 429 });
      if (Number(req.headers.get("content-length") ?? 0) > 256 * 1024) return new Response("too large", { status: 413 });
      return (async () => {
        let body: any;
        try { body = JSON.parse(await req.text()); } catch { return new Response("bad json", { status: 400 }); }
        const texts = body?.texts;
        if (body?.voice !== SPEECH_VOICE) return new Response("unknown voice", { status: 400 });
        if (!Array.isArray(texts) || texts.length > SPEECH_BATCH || texts.some((t) => typeof t !== "string" || !t.trim() || t.length > SPEECH_MAX_CHARS))
          return new Response("bad texts", { status: 400 });
        // a sentence not kept yet costs the Mac a render: those count against the caller's hourly budget
        const t0 = Date.now(), kept = texts.filter((t: string) => hasSpeech(SPEECH_VOICE, speechKey(t))).length;
        const allowed = texts.filter((t: string) => hasSpeech(SPEECH_VOICE, speechKey(t)) || allowSpeechRender(ip));
        const out = (await speech(allowed)).filter(Boolean);
        console.log(`speech  ${texts.length} asked, ${kept} kept, ${out.length - kept} rendered, ${texts.length - out.length} not sent, ${Date.now() - t0} ms`);
        return Response.json({ speech: out });
      })();
    }
    const img = url.pathname.match(/^\/img\/apple\/([A-Za-z0-9]{6,64})\.jpg$/);
    if (img && !allowImage(ip)) return new Response("slow down", { status: 429 });
    if (img) return lookAround(img[1]).then((file) => file
      ? new Response(Bun.file(file), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=2592000" } })
      : new Response("no look around", { status: 404 }));
    // the debug endpoints show where devices are: only on this Mac, never through the tunnel
    if (!isLocal(req, socketIp)) return new Response("not found", { status: 404 });
    if (url.pathname === "/api/status")
      return Response.json({
        queue: queueInfo(), speech: speechQueue(), tiles: stats(), recent: recentTiles(),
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
        if (typeof msg.device_id !== "string" || !msg.device_id.length || msg.device_id.length > 128)
          return ws.close(4001, "invalid device id");
        ws.data.authed = true;
        ws.data.planMode = msg.tile_plan === true;
        ws.data.deviceId = msg.device_id;
        ws.data.provider = providerFor(msg.map_source); // no field = server default (Apple Maps)
        send(ws, { t: "welcome", device_id: msg.device_id, server_time: Date.now(), research_time_s: researchTimeS, tile_plan: true });
        console.log(`device ${msg.device_id} connected (${sessions.size} open)`);
        if (!msg.tile_plan && validTile(msg.tile_id)) ask(ws, msg.tile_id, "high");
        return;
      }
      if (!ws.data.authed) return ws.close(4001, "hello first");
      audit("socket.receive", { session: ws.data.connectedAt, device: ws.data.deviceId, provider: ws.data.provider, message: msg });
      if (msg.t === "fix") {
        if (Number.isFinite(msg.lat) && Number.isFinite(msg.lng) && Math.abs(msg.lat) < 90 && Math.abs(msg.lng) <= 180 && Number.isFinite(msg.ts)) {
          ws.data.lastFix = msg;
          const publish = (areas: import("../../shared/areas").TourArea[]) => {
            // An older, slower fetch must not replace the catalog for a newer location/heading.
            if (!sessions.has(ws) || ws.data.lastFix !== msg) return;
            // The phone merges areas into its catalog, so send each area once per connection. (Two lookups, nearby
            // and the corridor ahead, return different sets: comparing whole sets resent ~250 KB on almost every fix.)
            const sent = ws.data.sentAreas ??= new Set();
            const fresh = areas.filter(a => !sent.has(a.id));
            if (!fresh.length && sent.size) return;
            for (const a of fresh) sent.add(a.id);
            send(ws, { t: "areas", areas: fresh });
          };
          void ensureStreetAreas(msg).then(publish).catch(error => console.warn("Street areas", String(error)));
          void ensureStreetCorridor(msg, researchTimeS).then(publish).catch(error => console.warn("Street corridor", String(error)));
        }
        return;
      }
      if (msg.t === "route_request" && typeof msg.id === "string" && msg.id.length <= 64 && msg.from && msg.to) {
        const id = msg.id;
        if (!allowRoute(ws.data.ip)) return send(ws, { t: "route", id, steps: null });
        walkingRoute(msg.from, msg.to).catch(() => null).then((steps) => send(ws, { t: "route", id, steps }));
        return;
      }
      if (msg.t === "tile_plan" && Array.isArray(msg.tile_ids) && msg.tile_ids.length <= MAX_RESEARCH_PLAN && msg.tile_ids.every(validTile)) {
        const ids = [...new Set(msg.tile_ids)];
        noteHeld(ws.data, ids, msg.have); // what the phone already holds (e.g. from before a reconnect)
        const allowed: string[] = [];
        for (const id of ids) {
          const key = tileKey(ws.data.provider, id);
          if (needsWork(key) && !allowNewTile(ws.data.ip)) send(ws, { t: "tile_status", tile_id: id, state: "failed", detail: "busy" });
          else allowed.push(key);
        }
        ws.data.requests++;
        replaceTilePlan(allowed, ws.data.listener, ids[0] ? tileKey(ws.data.provider, ids[0]) : undefined);
        return;
      }
      if (msg.t === "tile_request" && !ws.data.planMode && validTile(msg.tile_id)) {
        ws.data.requests++;
        ask(ws, msg.tile_id, msg.priority === "high" ? "high" : "normal");
      }
    },
    close(ws) {
      unsubscribeAll(ws.data.listener);
      sessions.delete(ws);
      if (ws.data.deviceId) console.log(`device ${ws.data.deviceId} disconnected${ws.data.skipped ? ` (${ws.data.skipped.n} repeat messages, ${(ws.data.skipped.bytes / 1e6).toFixed(1)} MB, not sent)` : ""}`);
    },
  },
});

console.log(`realtime-tours server on :${server.port}  (ws path /ws)`);
// the common cues, then every finished block's story, newest first: behind anything a phone asks for, one at a time
renderCuesAhead();
for (const g of readyGuides()) renderGuideAhead(g);

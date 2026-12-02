import type { TourArea } from "@shared/areas";
import type { ProviderId } from "@shared/providers";
import type { ClientMsg, ServerMsg } from "@shared/types";
import { partSentences } from "@shared/speech";
import type { ServerConfig } from "../config";
import { ensureStreetCorridor, type AreaCatalog } from "../geo/areas";
import { withFootprints } from "../geo/buildings";
import type { RateLimiter } from "../http/limits";
import { isValidFix, isValidHello, isValidRouteRequest, isValidTilePlan, parseClientMessage } from "../http/validation";
import { walkingRoute } from "../media/directions";
import type { SpeechService } from "../media/speech";
import type { Listener, TilePipeline } from "../pipeline/pipeline";
import { parseTileKey, providerFor, tileKey } from "../providers";
import type { AuditLogger } from "../storage/audit";
import { isNew, noteHeld, type Held } from "./dedupe";

type BaseSession = {
  ip: string;
  connectedAt: number;
  listener: Listener;
};

export type ReadySession = BaseSession & {
  phase: "ready";
  deviceId: string;
  provider: ProviderId;
  requests: number;
  lastFix?: Extract<ClientMsg, { t: "fix" }>;
  sentAreas: Set<string>;
} & Held;

export type Session = (BaseSession & { phase: "connecting" }) | ReadySession;

export type WS = import("bun").ServerWebSocket<Session>;

export interface WsContext {
  config: ServerConfig;
  audit: AuditLogger;
  limits: RateLimiter;
  pipeline: TilePipeline;
  speech: SpeechService;
  areas: AreaCatalog;
  sessions: Set<WS>;
}

export function createWsHandler(ctx: WsContext) {
  function send(ws: WS, msg: ServerMsg) {
    const ready = ws.data.phase === "ready" ? ws.data : undefined;
    if (msg.t === "tile_ready" && msg.guide) {
      msg = { ...msg, guide: withFootprints(msg.guide) };
      if (ready && !isNew(ready, msg)) return;
    } else if (ready && !isNew(ready, msg)) {
      return;
    }
    if (msg.t === "tile_ready" && !msg.guide.draft) ctx.speech.renderGuideAhead(msg.guide);
    else if (msg.t === "story_part") ctx.speech.renderAhead(partSentences(msg.part.text));
    ctx.audit.log("socket.send", {
      session: ws.data.connectedAt,
      device: ready?.deviceId,
      provider: ready?.provider,
      fix: ready?.lastFix,
      message: msg,
    });
    ws.send(JSON.stringify(msg));
  }

  return {
    idleTimeout: 120,
    maxPayloadLength: 16 * 1024,
    open(ws: WS) {
      // The phone only knows grid ids; the provider prefix stays on the server.
      ws.data.listener = (m) => send(ws, "tile_id" in m ? { ...m, tile_id: parseTileKey(m.tile_id).gridId } : m);
      ctx.sessions.add(ws);
    },
    message(ws: WS, raw: string | Buffer) {
      const parsed = parseClientMessage(String(raw));
      if (!parsed.ok) return send(ws, { t: "error", message: parsed.error });
      const msg = parsed.data;

      if (msg.t === "hello") {
        if (!isValidHello(msg)) return ws.close(4001, "invalid device id");
        ws.data = {
          phase: "ready",
          ip: ws.data.ip,
          connectedAt: ws.data.connectedAt,
          listener: ws.data.listener,
          deviceId: msg.device_id,
          provider: providerFor(msg.map_source, ctx.config.defaultProvider),
          requests: 0,
          sentAreas: new Set(),
        };
        send(ws, {
          t: "welcome",
          device_id: msg.device_id,
          server_time: Date.now(),
          research_time_s: ctx.config.researchTimeS,
          // Kept for already-shipped TestFlight builds that check welcome.tile_plan.
          tile_plan: true,
        });
        console.log(`device ${msg.device_id} connected (${ctx.sessions.size} open)`);
        return;
      }

      if (ws.data.phase !== "ready") return ws.close(4001, "hello first");
      const session = ws.data;
      ctx.audit.log("socket.receive", {
        session: session.connectedAt,
        device: session.deviceId,
        provider: session.provider,
        message: msg,
      });

      switch (msg.t) {
        case "fix": {
          if (!isValidFix(msg)) return;
          session.lastFix = msg;
          const publish = (areas: TourArea[]) => {
            if (!ctx.sessions.has(ws) || ws.data !== session || session.lastFix !== msg) return;
            const fresh = areas.filter((a) => !session.sentAreas.has(a.id));
            if (!fresh.length && session.sentAreas.size) return;
            for (const a of fresh) session.sentAreas.add(a.id);
            send(ws, { t: "areas", areas: fresh });
          };
          const load = (p: { lat: number; lng: number }) => ctx.areas.ensureStreetAreas(p);
          void load(msg).then(publish).catch((error) => console.warn("Street areas", String(error)));
          void ensureStreetCorridor(msg, ctx.config.researchTimeS, load)
            .then(publish)
            .catch((error) => console.warn("Street corridor", String(error)));
          return;
        }
        case "route_request": {
          if (!isValidRouteRequest(msg)) return;
          const id = msg.id;
          if (!ctx.limits.allowRoute(session.ip)) return send(ws, { t: "route", id, steps: null });
          void walkingRoute(msg.from, msg.to)
            .catch(() => null)
            .then((steps) => send(ws, { t: "route", id, steps }));
          return;
        }
        case "tile_plan": {
          if (!isValidTilePlan(msg)) return;
          const ids = [...new Set(msg.tile_ids)];
          noteHeld(session, ids, msg.have);
          const allowed: string[] = [];
          for (const id of ids) {
            const key = tileKey(session.provider, id);
            if (ctx.pipeline.needsWork(key) && !ctx.limits.allowNewTile(session.ip)) {
              send(ws, { t: "tile_status", tile_id: id, state: "failed", detail: "busy" });
            } else {
              allowed.push(key);
            }
          }
          session.requests++;
          ctx.pipeline.replaceTilePlan(allowed, session.listener, ids[0] ? tileKey(session.provider, ids[0]) : undefined);
          return;
        }
        case "tile_request":
          // Legacy client message replaced by tile_plan; ignored.
          return;
      }
    },
    close(ws: WS) {
      ctx.pipeline.unsubscribeAll(ws.data.listener);
      ctx.sessions.delete(ws);
      if (ws.data.phase === "ready") {
        console.log(
          `device ${ws.data.deviceId} disconnected${ws.data.skipped ? ` (${ws.data.skipped.n} repeat messages, ${(ws.data.skipped.bytes / 1e6).toFixed(1)} MB, not sent)` : ""}`,
        );
      }
    },
  };
}

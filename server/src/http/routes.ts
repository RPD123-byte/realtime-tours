import { tileIdAt } from "@shared/geo";
import { SPEECH_VOICE } from "@shared/speech";
import type { ServerConfig } from "../config";
import type { LookAroundService } from "../media/lookaround";
import { speechKey, type SpeechService } from "../media/speech";
import type { TilePipeline } from "../pipeline/pipeline";
import type { AuditLogger } from "../storage/audit";
import type { TourStore } from "../storage/db";
import type { Session, WS } from "../ws/handler";
import { clientIp, isLocal, type RateLimiter } from "./limits";
import { validateSpeechBody, validateTelemetryBody } from "./validation";

export interface HttpContext {
  config: ServerConfig;
  store: TourStore;
  audit: AuditLogger;
  limits: RateLimiter;
  pipeline: TilePipeline;
  speech: SpeechService;
  lookAround: LookAroundService;
  sessions: Set<WS>;
}

async function readBoundedBody(req: Request, maxBytes: number): Promise<{ ok: true; text: string } | { ok: false; response: Response }> {
  const reader = req.body?.getReader();
  if (!reader) return { ok: false, response: new Response("missing body", { status: 400 }) };
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      return { ok: false, response: new Response("too large", { status: 413 }) };
    }
    chunks.push(value);
  }
  return { ok: true, text: await new Response(Buffer.concat(chunks)).text() };
}

export function createFetchHandler(ctx: HttpContext) {
  return (req: Request, srv: import("bun").Server<Session>): Response | Promise<Response> | undefined => {
    const url = new URL(req.url);
    const socketIp = srv.requestIP(req)?.address;
    const ip = clientIp(req, socketIp);

    if (url.pathname === "/ws") {
      const ok = srv.upgrade(req, {
        data: {
          phase: "connecting",
          ip,
          connectedAt: Date.now(),
        } as Session,
      });
      return ok ? undefined : new Response("upgrade failed", { status: 400 });
    }

    if (url.pathname === "/health") {
      return Response.json({ ok: true });
    }

    if (url.pathname === "/api/telemetry" && req.method === "POST") {
      return (async () => {
        const raw = await readBoundedBody(req, 1024 * 1024);
        if (!raw.ok) return raw.response;
        try {
          const parsed = JSON.parse(raw.text);
          const valid = validateTelemetryBody(parsed);
          if (!valid.ok) return new Response(valid.error, { status: valid.status ?? 400 });
          ctx.audit.log("client.batch", valid.data);
          return Response.json({ ok: true });
        } catch {
          return new Response("telemetry not saved", { status: 500 });
        }
      })();
    }

    if (url.pathname === "/api/speech" && req.method === "POST") {
      if (!ctx.limits.allowSpeech(ip)) return new Response("too many", { status: 429 });
      if (Number(req.headers.get("content-length") ?? 0) > 256 * 1024) return new Response("too large", { status: 413 });
      return (async () => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(await req.text());
        } catch {
          return new Response("bad json", { status: 400 });
        }
        const valid = validateSpeechBody(parsed);
        if (!valid.ok) return new Response(valid.error, { status: valid.status ?? 400 });
        const { texts } = valid.data;
        const t0 = Date.now();
        const kept = texts.filter((t) => ctx.store.hasSpeech(SPEECH_VOICE, speechKey(t))).length;
        const allowed = texts.filter((t) => ctx.store.hasSpeech(SPEECH_VOICE, speechKey(t)) || ctx.limits.allowSpeechRender(ip));
        const out = (await ctx.speech.speech(allowed)).filter(Boolean);
        console.log(`speech  ${texts.length} asked, ${kept} kept, ${out.length - kept} rendered, ${texts.length - out.length} not sent, ${Date.now() - t0} ms`);
        return Response.json({ speech: out });
      })();
    }

    const img = url.pathname.match(/^\/img\/apple\/([A-Za-z0-9]{6,64})\.jpg$/);
    if (img) {
      if (!ctx.limits.allowImage(ip)) return new Response("slow down", { status: 429 });
      return ctx.lookAround
        .fetch(img[1])
        .then((file) =>
          file
            ? new Response(Bun.file(file), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=2592000" } })
            : new Response("no look around", { status: 404 }),
        );
    }

    // Debug endpoints reveal live device locations: only answer on this Mac, never through a tunnel.
    if (!isLocal(req, socketIp)) return new Response("not found", { status: 404 });

    if (url.pathname === "/api/status") {
      return Response.json({
        queue: ctx.pipeline.queueInfo(),
        speech: ctx.speech.queueInfo(),
        tiles: ctx.store.stats(),
        recent: ctx.store.recentTiles(),
        devices: [...ctx.sessions].flatMap((s) =>
          s.data.phase === "ready"
            ? [
                {
                  device: s.data.deviceId,
                  lastFix: s.data.lastFix,
                  requests: s.data.requests,
                  since: s.data.connectedAt,
                },
              ]
            : [],
        ),
      });
    }

    if (url.pathname.startsWith("/api/tile/")) {
      return Response.json(ctx.store.getTile(decodeURIComponent(url.pathname.slice(10))));
    }

    if (url.pathname === "/api/near") {
      const lat = Number(url.searchParams.get("lat"));
      const lng = Number(url.searchParams.get("lng"));
      return Response.json({
        tile: tileIdAt(lat, lng),
        places: ctx.store.placesNear(lat, lng, Number(url.searchParams.get("r") || 150)),
      });
    }

    return new Response("not found", { status: 404 });
  };
}

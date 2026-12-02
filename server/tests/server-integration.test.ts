import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { SPEECH_VOICE } from "@shared/speech";
import { loadConfig } from "../src/config";
import { AreaCatalog } from "../src/geo/areas";
import { RateLimiter } from "../src/http/limits";
import { createFetchHandler } from "../src/http/routes";
import { LookAroundService } from "../src/media/lookaround";
import { SpeechService } from "../src/media/speech";
import { TilePipeline } from "../src/pipeline/pipeline";
import { AuditLogger } from "../src/storage/audit";
import { TourStore } from "../src/storage/db";
import { createWsHandler, type Session, type WS } from "../src/ws/handler";

const dir = mkdtempSync(`${tmpdir()}/server-int-`);
const fakeLog = `${dir}/tts.log`;
writeFileSync(fakeLog, "");

const config = {
  ...loadConfig({}),
  port: 0,
  dataDir: dir,
  dbPath: `${dir}/tours.sqlite`,
  speechDir: `${dir}/speech`,
  logsDir: `${dir}/logs`,
  areasDir: `${dir}/areas`,
  imagesDir: `${dir}/img`,
  captureConsole: false,
  prewarmSpeech: false,
};

const audit = new AuditLogger(config.logsDir);
const store = new TourStore({ dbPath: config.dbPath, speechDir: config.speechDir, audit });
const limits = new RateLimiter(config.limits);
const areas = new AreaCatalog(config.areasDir);
const pipeline = new TilePipeline({ store, audit, concurrency: 1 });
const speech = new SpeechService({
  store,
  audit,
  pythonPath: new URL("./fixtures/fake-tts.ts", import.meta.url).pathname,
  workerArgs: ["--log", fakeLog],
});
const lookAround = new LookAroundService(config.imagesDir);
const sessions = new Set<WS>();

const fetchHandler = createFetchHandler({ config, store, audit, limits, pipeline, speech, lookAround, sessions });
const wsHandler = createWsHandler({ config, audit, limits, pipeline, speech, areas, sessions });

const fakeServer = (ip = "127.0.0.1") =>
  ({
    requestIP: () => ({ address: ip, port: 54321, family: "IPv4" as const }),
    upgrade: () => true,
  }) as unknown as import("bun").Server<Session>;

afterAll(() => {
  speech.close();
  store.close();
  audit.close();
});

test("HTTP health, telemetry validation, speech rendering, and local-only debug routes", async () => {
  const health = await fetchHandler(new Request("http://localhost/health"), fakeServer());
  expect(health?.status).toBe(200);
  expect(await health!.json()).toEqual({ ok: true });

  const badTel = await fetchHandler(
    new Request("http://localhost/api/telemetry", { method: "POST", body: JSON.stringify({ device: 123, events: "nope" }) }),
    fakeServer(),
  );
  expect(badTel?.status).toBe(400);

  const okTel = await fetchHandler(
    new Request("http://localhost/api/telemetry", { method: "POST", body: JSON.stringify({ device: "test-phone", events: [{ t: "boot" }] }) }),
    fakeServer(),
  );
  expect(okTel?.status).toBe(200);
  expect(await okTel!.json()).toEqual({ ok: true });

  const badVoice = await fetchHandler(
    new Request("http://localhost/api/speech", { method: "POST", body: JSON.stringify({ voice: "wrong-voice", texts: ["Hello."] }) }),
    fakeServer(),
  );
  expect(badVoice?.status).toBe(400);

  const okSpeech = await fetchHandler(
    new Request("http://localhost/api/speech", {
      method: "POST",
      body: JSON.stringify({ voice: SPEECH_VOICE, texts: ["Hello from the test server."] }),
    }),
    fakeServer(),
  );
  expect(okSpeech?.status).toBe(200);
  const body = (await okSpeech!.json()) as { speech: { text: string; mp3: string }[] };
  expect(body.speech).toHaveLength(1);
  expect(body.speech[0].text).toBe("Hello from the test server.");
  expect(Buffer.from(body.speech[0].mp3, "base64").toString()).toBe("mp3:Hello from the test server.");

  // Debug endpoint works locally...
  const localStatus = await fetchHandler(new Request("http://localhost/api/status"), fakeServer("127.0.0.1"));
  expect(localStatus?.status).toBe(200);
  // ...and is hidden when forwarded via Tailscale Serve / tunnel headers
  const tunneledStatus = await fetchHandler(
    new Request("http://localhost/api/status", { headers: { "x-forwarded-for": "100.64.0.9" } }),
    fakeServer("127.0.0.1"),
  );
  expect(tunneledStatus?.status).toBe(404);
});

test("WebSocket hello handshake, invalid json handling, and pre-hello guard", () => {
  const sent: Record<string, unknown>[] = [];
  let closed: { code?: number; reason?: string } | null = null;
  const makeWs = () =>
    ({
      data: { phase: "connecting", ip: "127.0.0.1", connectedAt: Date.now() } as Session,
      send: (raw: string) => {
        sent.push(JSON.parse(raw));
        return raw.length;
      },
      close: (code?: number, reason?: string) => {
        closed = { code, reason };
      },
    }) as unknown as WS;

  const ws1 = makeWs();
  wsHandler.open(ws1);
  wsHandler.message(ws1, "not-json");
  wsHandler.message(ws1, JSON.stringify({ t: "hello", device_id: "int-phone" }));
  expect(ws1.data.phase).toBe("ready");
  wsHandler.close(ws1);

  expect(sent[0]).toEqual({ t: "error", message: "bad json" });
  expect(sent[1]?.t).toBe("welcome");
  expect(sent[1]?.device_id).toBe("int-phone");

  const ws2 = makeWs();
  wsHandler.open(ws2);
  wsHandler.message(ws2, JSON.stringify({ t: "fix", lat: 55.68, lng: 12.57, ts: Date.now() }));
  wsHandler.close(ws2);
  expect(closed).toEqual({ code: 4001, reason: "hello first" });
});

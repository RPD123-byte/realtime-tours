import { loadConfig, type ServerConfig } from "./config";
import { AreaCatalog } from "./geo/areas";
import { RateLimiter } from "./http/limits";
import { createFetchHandler } from "./http/routes";
import { LookAroundService } from "./media/lookaround";
import { SpeechService } from "./media/speech";
import { TilePipeline } from "./pipeline/pipeline";
import { AuditLogger } from "./storage/audit";
import { TourStore } from "./storage/db";
import { createWsHandler, type Session, type WS } from "./ws/handler";

export interface RunningServer {
  config: ServerConfig;
  server: import("bun").Server<Session>;
  port: number;
  store: TourStore;
  audit: AuditLogger;
  limits: RateLimiter;
  areas: AreaCatalog;
  pipeline: TilePipeline;
  speech: SpeechService;
  lookAround: LookAroundService;
  sessions: Set<WS>;
  close: () => void;
}

/**
 * Composition root: wires storage, queues, media workers, HTTP routes, and WebSocket handlers explicitly
 * with zero hidden import-time side effects, and returns a clean `close()` handle for graceful shutdown & tests.
 */
export function createServer(overrides: Partial<ServerConfig> = {}): RunningServer {
  const base = loadConfig();
  const config: ServerConfig = {
    ...base,
    ...overrides,
    limits: { ...base.limits, ...overrides.limits },
  };

  const audit = new AuditLogger(config.logsDir, 50, config.loggingEnabled);
  if (config.loggingEnabled && config.captureConsole) audit.captureConsole();

  const store = new TourStore({ dbPath: config.dbPath, speechDir: config.speechDir, audit });
  const limits = new RateLimiter(config.limits);
  const areas = new AreaCatalog(config.areasDir);
  areas.loadFromDisk();

  const pipeline = new TilePipeline({
    store,
    audit,
    concurrency: config.claudeConcurrency,
    narrativeModel: config.narrativeModel,
  });

  const speech = new SpeechService({
    store,
    audit,
    pythonPath: config.ttsPython,
    scriptPath: config.ttsScript,
    stderrInherit: config.ttsStderr,
  });

  const lookAround = new LookAroundService(config.imagesDir);
  const sessions = new Set<WS>();

  const ctx = { config, store, audit, limits, areas, pipeline, speech, lookAround, sessions };
  const server = Bun.serve<Session>({
    port: config.port,
    fetch: createFetchHandler(ctx),
    websocket: createWsHandler(ctx),
  });

  if (config.prewarmSpeech) {
    speech.renderCuesAhead();
    for (const g of store.readyGuides()) speech.renderGuideAhead(g);
  }

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    server.stop(true);
    speech.close();
    store.close();
    audit.close();
  };

  return { config, server, port: server.port, store, audit, limits, areas, pipeline, speech, lookAround, sessions, close };
}

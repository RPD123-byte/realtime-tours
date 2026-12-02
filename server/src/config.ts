import { resolve } from "node:path";
import { researchTimeSeconds } from "@shared/geo";
import { DEFAULT_PROVIDER, isProvider, type ProviderId } from "@shared/providers";

export interface RateLimitConfig {
  newTilesPerIpHour: number;
  newTilesPerDay: number;
  routesPerIpMinute: number;
  imagesPerIpMinute: number;
  speechPerIpMinute: number;
  speechRendersPerIpHour: number;
}

export interface ServerConfig {
  port: number;
  dataDir: string;
  dbPath: string;
  speechDir: string;
  logsDir: string;
  areasDir: string;
  imagesDir: string;
  claudeCwd: string;
  researchTimeS: number;
  defaultProvider: ProviderId;
  claudeConcurrency: number;
  claudeModel: string;
  narrativeModel: string;
  ttsPython: string;
  ttsScript: string;
  ttsStderr: boolean;
  limits: RateLimitConfig;
  captureConsole: boolean;
  prewarmSpeech: boolean;
}

const SERVER_ROOT = resolve(new URL("..", import.meta.url).pathname);

function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return value !== undefined && value !== "" && Number.isFinite(n) ? n : fallback;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): ServerConfig {
  const dataDir = env.TOURS_DATA_DIR ? resolve(env.TOURS_DATA_DIR) : resolve(SERVER_ROOT, "data");
  const dbPath = env.TOURS_DB_PATH ? resolve(env.TOURS_DB_PATH) : resolve(dataDir, "tours.sqlite");
  const speechDir = env.SPEECH_DIR ? resolve(env.SPEECH_DIR) : resolve(dataDir, "speech");
  return {
    port: num(env.PORT, 8787),
    dataDir,
    dbPath,
    speechDir,
    logsDir: env.LOGS_DIR ? resolve(env.LOGS_DIR) : resolve(dataDir, "logs"),
    areasDir: env.AREAS_DIR ? resolve(env.AREAS_DIR) : resolve(dataDir, "areas"),
    imagesDir: env.IMAGES_DIR ? resolve(env.IMAGES_DIR) : resolve(dataDir, "img"),
    claudeCwd: resolve(dataDir, "claude-cwd"),
    researchTimeS: researchTimeSeconds(env.RESEARCH_TIME_S ? Number(env.RESEARCH_TIME_S) : undefined),
    defaultProvider: isProvider(env.PLACE_PROVIDER) ? env.PLACE_PROVIDER : DEFAULT_PROVIDER,
    claudeConcurrency: num(env.CLAUDE_CONCURRENCY, 2),
    claudeModel: env.CLAUDE_MODEL || "sonnet",
    narrativeModel: env.NARRATIVE_MODEL || "sonnet",
    ttsPython: env.TTS_PYTHON || resolve(SERVER_ROOT, "tts/.venv/bin/python"),
    ttsScript: env.TTS_SCRIPT || resolve(SERVER_ROOT, "tts/speak.py"),
    ttsStderr: Boolean(env.TTS_STDERR),
    limits: {
      newTilesPerIpHour: num(env.NEW_TILES_PER_IP_HOUR, 80),
      newTilesPerDay: num(env.NEW_TILES_PER_DAY, 500),
      routesPerIpMinute: num(env.ROUTES_PER_IP_MINUTE, 20),
      imagesPerIpMinute: num(env.IMAGES_PER_IP_MINUTE, 240),
      speechPerIpMinute: num(env.SPEECH_PER_IP_MINUTE, 120),
      speechRendersPerIpHour: num(env.SPEECH_RENDERS_PER_IP_HOUR, 900),
    },
    captureConsole: true,
    prewarmSpeech: true,
  };
}

export { SERVER_ROOT };

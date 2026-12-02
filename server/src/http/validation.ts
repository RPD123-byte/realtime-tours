import { getArea } from "@shared/areas";
import { MAX_RESEARCH_PLAN } from "@shared/researchPlan";
import { SPEECH_BATCH, SPEECH_MAX_CHARS, SPEECH_VOICE } from "@shared/speech";
import type { ClientMsg } from "@shared/types";

export type ValidationResult<T> = { ok: true; data: T } | { ok: false; error: string; status?: number };

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function isValidCoord(lat: unknown, lng: unknown): lat is number {
  return typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) < 90 && Math.abs(lng) <= 180;
}

export function isValidTileId(id: unknown): id is string {
  return typeof id === "string" && (/^-?\d{1,8}:-?\d{1,8}$/.test(id) || (/^block-[a-f0-9]{16}$/.test(id) && !!getArea(id)));
}

export function validateTelemetryBody(raw: unknown): ValidationResult<{ device: string; events: unknown[]; [k: string]: unknown }> {
  if (!isRecord(raw) || typeof raw.device !== "string" || !Array.isArray(raw.events) || raw.events.length > 100) {
    return { ok: false, error: "invalid batch", status: 400 };
  }
  return { ok: true, data: raw as { device: string; events: unknown[] } };
}

export function validateSpeechBody(raw: unknown): ValidationResult<{ voice: string; texts: string[] }> {
  if (!isRecord(raw) || raw.voice !== SPEECH_VOICE) {
    return { ok: false, error: "unknown voice", status: 400 };
  }
  const texts = raw.texts;
  if (
    !Array.isArray(texts) ||
    texts.length > SPEECH_BATCH ||
    texts.some((t) => typeof t !== "string" || !t.trim() || t.length > SPEECH_MAX_CHARS)
  ) {
    return { ok: false, error: "bad texts", status: 400 };
  }
  return { ok: true, data: { voice: SPEECH_VOICE, texts } };
}

export function parseClientMessage(raw: string): ValidationResult<ClientMsg> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, error: "bad json" };
  }
  if (!isRecord(parsed) || typeof parsed.t !== "string") {
    return { ok: false, error: "invalid message" };
  }
  return { ok: true, data: parsed as ClientMsg };
}

export function isValidHello(msg: Extract<ClientMsg, { t: "hello" }>): boolean {
  return typeof msg.device_id === "string" && msg.device_id.length > 0 && msg.device_id.length <= 128;
}

export function isValidFix(msg: Extract<ClientMsg, { t: "fix" }>): boolean {
  return isValidCoord(msg.lat, msg.lng) && typeof msg.ts === "number" && Number.isFinite(msg.ts);
}

export function isValidRouteRequest(msg: Extract<ClientMsg, { t: "route_request" }>): boolean {
  return (
    typeof msg.id === "string" &&
    msg.id.length <= 64 &&
    isRecord(msg.from) &&
    isRecord(msg.to) &&
    isValidCoord(msg.from.lat, msg.from.lng) &&
    isValidCoord(msg.to.lat, msg.to.lng)
  );
}

export function isValidTilePlan(msg: Extract<ClientMsg, { t: "tile_plan" }>): boolean {
  return Array.isArray(msg.tile_ids) && msg.tile_ids.length <= MAX_RESEARCH_PLAN && msg.tile_ids.every(isValidTileId);
}

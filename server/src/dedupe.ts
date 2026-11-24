import type { ServerMsg } from "../../shared/types";
import { guideHash } from "../../shared/guideHash";

/** What one connection's phone already holds: guideHash per block, story parts sent, and what was not resent. */
export type Held = { sentGuides?: Map<string, string>; sentParts?: Set<string>; skipped?: { n: number; bytes: number } };

/**
 * Whether this message carries anything the phone doesn't already have. Every plan change re-subscribes the phone to
 * its blocks, which used to resend each ready guide in full: 26 of 39 MB on 24 Nov were byte-identical repeats on the
 * same connection. A message that is not sent is counted in `held.skipped`.
 */
export function isNew(held: Held, msg: ServerMsg): boolean {
  if (msg.t === "tile_ready" && msg.guide) {
    const h = guideHash(msg.guide);
    const sent = (held.sentGuides ??= new Map());
    if (sent.get(msg.tile_id) === h) return skipped(held, JSON.stringify(msg.guide).length);
    sent.set(msg.tile_id, h);
  } else if (msg.t === "story_part") {
    const key = `${msg.tile_id}|${msg.index}|${JSON.stringify(msg.part)}`;
    const parts = (held.sentParts ??= new Set());
    if (parts.has(key)) return skipped(held, key.length);
    parts.add(key);
  }
  return true;
}
function skipped(held: Held, bytes: number) {
  const s = (held.skipped ??= { n: 0, bytes: 0 });
  s.n++; s.bytes += bytes;
  return false;
}

/** The guides the phone says it holds (e.g. from before a reconnect), for the blocks it asked for. */
export function noteHeld(held: Held, ids: string[], have: unknown) {
  if (!have || typeof have !== "object") return;
  const sent = (held.sentGuides ??= new Map());
  for (const id of ids) { const h = (have as Record<string, unknown>)[id]; if (typeof h === "string") sent.set(id, h); }
}

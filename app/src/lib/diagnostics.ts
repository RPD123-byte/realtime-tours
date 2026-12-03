import Constants from "expo-constants";
import { appendDiagnostic, pendingDiagnostics, acknowledgeDiagnostics, deviceId } from "./cache";
const session = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
let loggingEnabled = Boolean((Constants.expoConfig?.extra as { enableLogging?: boolean } | undefined)?.enableLogging);
let endpoint: string | undefined;
let busy = false;
let started = false;
let failures = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
const BATCH_BYTES = 900_000;

export const isLoggingEnabled = () => loggingEnabled;
export function setLoggingEnabled(enabled: boolean) {
  loggingEnabled = enabled;
  if (!enabled && flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
}
// Logging every send, fix and sentence cost a SQLite write each and kept an upload going every few seconds (the phone's
// radio never slept). Only faults and each new guide for a block are kept now; the call sites stay, as test hooks.
const FAULT = /fail|error|stall|repair|unavailable|lost|no_fix|_cut|invalid|denied/;
/** Whether an event is worth keeping: a fault, or a new guide (summary) for a block. */
export function kept(event: string, data: unknown): boolean {
  if (event === "guide.ready" || FAULT.test(event)) return true;
  return event === "voice.status" && (data as { state?: string } | null)?.state === "failed";
}
const SEND_AFTER_MS = 30_000; // events are batched: one upload half a minute after the first, not one per event
/** A summary of an oversized event: what it was and how big, without its body. */
export function standIn(json: string): string {
  try {
    const e = JSON.parse(json), d = e.data ?? {};
    const inner = d.t ? d : d.message ?? {};
    return JSON.stringify({ ...e, data: { truncated: true, chars: json.length, t: inner.t, tile_id: inner.tile_id ?? d.tile_id, key: d.key } });
  } catch { return JSON.stringify({ ts: new Date().toISOString(), event: "diagnostic.unreadable", data: { chars: json.length } }); }
}
export function recordDiagnostic(event: string, data: unknown) {
  if (!loggingEnabled) return;
  if (typeof __DEV__ !== "undefined" && __DEV__ && /^playback\.(pause_toggle|seek|history|replay)/.test(event)) console.log(`[control] ${event} ${JSON.stringify(data, (k, v) => (k === "fix" ? undefined : v))}`);
  if (!kept(event, data)) return;
  try { appendDiagnostic(JSON.stringify({ ts: new Date().toISOString(), session, event, data })); }
  catch (error) { console.error("Diagnostic history write failed", error); }
  scheduleFlush(SEND_AFTER_MS);
}
export function startDiagnostics(base: string) {
  if (!loggingEnabled) return;
  endpoint = `${base}/api/telemetry`;
  if (!started) { started = true; void flushDiagnostics(); } // whatever is left from last time
}
function scheduleFlush(ms: number) {
  if (flushTimer || !endpoint) return;
  flushTimer = setTimeout(() => { flushTimer = null; void flushDiagnostics(); }, ms);
}
async function flushDiagnostics() {
  if (busy || !endpoint) return;
  busy = true;
  let failed = false;
  try {
    let size = 0;
    // A row too big for a batch on its own (a whole guide received at once) is sent as a short stand-in. Skipped, it
    // stayed first in line and every batch after it came out empty: phone telemetry stopped for good.
    const rows = pendingDiagnostics().map(row => (row.json.length * 4 + 128 < BATCH_BYTES ? row : { id: row.id, json: standIn(row.json) }))
      .filter(row => (size += row.json.length * 4 + 128) < BATCH_BYTES);
    if (rows.length) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ device: deviceId(), events: rows.map(r => ({ id: r.id, ...JSON.parse(r.json) })) }), signal: controller.signal });
        if (response.ok) { acknowledgeDiagnostics(rows.map(r => r.id)); failures = 0; }
        else { failed = true; failures++; console.warn(`Diagnostics upload refused: ${response.status}`); }
      } finally { clearTimeout(timer); }
    }
  } catch { failed = true; failures++; /* SQLite outbox retries after network loss; history is never deleted. */ }
  finally {
    busy = false;
    // Nothing left: no timer at all until the next event. A backlog drains in steps; a failed upload backs off.
    if (pendingDiagnostics().length) scheduleFlush(failed ? Math.min(10 * 60_000, 5000 * 2 ** failures) : 5000);
  }
}

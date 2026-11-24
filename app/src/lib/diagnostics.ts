import { appendDiagnostic, pendingDiagnostics, acknowledgeDiagnostics, deviceId } from "./cache";
const session = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
let endpoint: string | undefined;
let busy = false;
let started = false;
let idle = 0, failures = 0, failed = false;
const BATCH_BYTES = 900_000;
/** A summary of an oversized event: what it was and how big, without its body. */
export function standIn(json: string): string {
  try {
    const e = JSON.parse(json), d = e.data ?? {};
    const inner = d.t ? d : d.message ?? {};
    return JSON.stringify({ ...e, data: { truncated: true, chars: json.length, t: inner.t, tile_id: inner.tile_id ?? d.tile_id, key: d.key } });
  } catch { return JSON.stringify({ ts: new Date().toISOString(), event: "diagnostic.unreadable", data: { chars: json.length } }); }
}
export function recordDiagnostic(event: string, data: unknown) {
  try { appendDiagnostic(JSON.stringify({ ts: new Date().toISOString(), session, event, data })); }
  catch (error) { console.error("Diagnostic history write failed", error); }
}
export function startDiagnostics(base: string) {
  endpoint = `${base}/api/telemetry`;
  if (!started) { started = true; void flushDiagnostics(); }
}
async function flushDiagnostics() {
  if (busy || !endpoint) return;
  busy = true;
  failed = false;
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
    // soon while there's a backlog, slowly when there's nothing to send or the upload failed
    const left = pendingDiagnostics().length;
    idle = left ? 0 : Math.min(idle + 1, 6);
    setTimeout(() => { void flushDiagnostics(); }, left ? (failed ? Math.min(60_000, 5000 * 2 ** failures) : 5000) : 5000 * idle);
  }
}

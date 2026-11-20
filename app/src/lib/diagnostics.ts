import { appendDiagnostic, pendingDiagnostics, acknowledgeDiagnostics, deviceId } from "./cache";
const session = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
let endpoint: string | undefined;
let busy = false;
let started = false;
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
  try {
    let size = 0;
    const rows = pendingDiagnostics().filter(row => {
      size += row.json.length * 4 + 128;
      return size < 900_000;
    });
    if (rows.length) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const response = await fetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ device: deviceId(), events: rows.map(r => ({ id: r.id, ...JSON.parse(r.json) })) }), signal: controller.signal });
        if (response.ok) acknowledgeDiagnostics(rows.map(r => r.id));
      } finally { clearTimeout(timer); }
    }
  } catch { /* SQLite outbox retries after network loss; history is never deleted. */ }
  finally { busy = false; setTimeout(() => { void flushDiagnostics(); }, 5000); }
}

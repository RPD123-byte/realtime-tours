// Checks the Realtime Tours server over Tailscale: HTTPS /health and WebSocket welcome.
// Usage: bun scripts/verify-tailscale.ts [wss://<host>/ws]
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

const APP_STORE_TAILSCALE = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

function detectTailscaleWs(): string {
  const bin = Bun.which("tailscale") ?? (existsSync(APP_STORE_TAILSCALE) ? APP_STORE_TAILSCALE : "tailscale");
  const out = execFileSync(bin, ["status", "--json"], { encoding: "utf8", timeout: 5000 });
  const status = JSON.parse(out) as { BackendState?: string; Self?: { DNSName?: string } };
  const dns = status.Self?.DNSName?.replace(/\.$/, "");
  if (status.BackendState !== "Running" || !dns) throw new Error("Tailscale is not running; pass wss://<host>/ws explicitly");
  return `wss://${dns}/ws`;
}

const url = process.argv[2] || detectTailscaleWs();
if (!/^wss?:\/\//.test(url)) throw new Error("Usage: bun scripts/verify-tailscale.ts [wss://<host>/ws]");

const health = url.replace(/^ws(s?):/, "http$1:").replace(/\/ws$/, "/health");
const res = await fetch(health, { signal: AbortSignal.timeout(15_000) });
const body = await res.text();
console.log(`HTTPS ${health}: ${res.status} ${body.slice(0, 80)}`);
if (!res.ok || !body.includes('"ok":true')) process.exit(1);

const ok = await new Promise<boolean>((resolve) => {
  const ws = new WebSocket(url);
  const timer = setTimeout(() => { console.log("WebSocket: no welcome within 10 s"); resolve(false); }, 10_000);
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", device_id: `verify-${Date.now()}`, tile_plan: true }));
  ws.onmessage = (e) => {
    try {
      const m = JSON.parse(String(e.data));
      if (m.t === "welcome") { console.log("WebSocket: welcome received"); clearTimeout(timer); ws.close(); resolve(true); }
    } catch { /* ignore */ }
  };
  ws.onerror = () => { console.log("WebSocket: error"); clearTimeout(timer); resolve(false); };
});
process.exit(ok ? 0 : 1);

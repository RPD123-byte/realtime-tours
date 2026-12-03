// Checks the Realtime Tours server over Tailscale: HTTPS /health and WebSocket welcome.
// Usage: bun scripts/verify-tailscale.ts [wss://<host>/ws]
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const APP_STORE_TAILSCALE = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
const TSNET_DNS_FILE = join(homedir(), ".config", "realtime-tours", "tsnet", "dns-name");

function detectTailscaleWs(): string {
  if (existsSync(TSNET_DNS_FILE)) {
    const dns = readFileSync(TSNET_DNS_FILE, "utf8").trim().replace(/\.$/, "");
    if (dns) return `wss://${dns}/ws`;
  }
  const bin = Bun.which("tailscale") ?? (existsSync(APP_STORE_TAILSCALE) ? APP_STORE_TAILSCALE : "tailscale");
  const out = execFileSync(bin, ["status", "--json"], { encoding: "utf8", timeout: 5000 });
  const status = JSON.parse(out) as {
    BackendState?: string;
    Self?: { DNSName?: string };
    Peer?: Record<string, { DNSName?: string }>;
  };
  const peers = Object.values(status.Peer ?? {}).map((p) => p.DNSName?.replace(/\.$/, "")).filter(Boolean) as string[];
  const dedicated = peers.find((d) => d.split(".")[0] === "realtime-tours");
  if (dedicated) return `wss://${dedicated}/ws`;
  const selfDns = status.Self?.DNSName?.replace(/\.$/, "");
  if (status.BackendState === "Running" && selfDns) return `wss://${selfDns}/ws`;
  throw new Error("Could not detect realtime-tours Tailscale URL; pass wss://<host>/ws explicitly");
}

const url = process.argv[2] || detectTailscaleWs();
if (!/^wss?:\/\//.test(url)) throw new Error("Usage: bun scripts/verify-tailscale.ts [wss://<host>/ws]");

const health = url.replace(/^ws(s?):/, "http$1:").replace(/\/ws$/, "/health");
const res = await fetch(health, { signal: AbortSignal.timeout(60_000) });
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

// Checks the public tour endpoint from outside: HTTPS /health and a WebSocket hello that gets "welcome".
// Usage: bun scripts/verify-tunnel.ts wss://tours.example.com/ws
const url = process.argv[2];
if (!/^wss?:\/\//.test(url ?? "")) throw new Error("Usage: bun scripts/verify-tunnel.ts wss://<host>/ws");
const health = url.replace(/^ws(s?):/, "http$1:").replace(/\/ws$/, "/health");
const res = await fetch(health, { signal: AbortSignal.timeout(10_000) });
const body = await res.text();
console.log(`HTTPS ${health}: ${res.status} ${body.slice(0, 80)}`);
if (!res.ok || !body.includes('"ok":true')) process.exit(1);

const ok = await new Promise<boolean>((resolve) => {
  const ws = new WebSocket(url);
  const timer = setTimeout(() => { console.log("WebSocket: no welcome within 10 s"); resolve(false); }, 10_000);
  ws.onopen = () => ws.send(JSON.stringify({ t: "hello", device_id: `verify-${Date.now()}`, tile_plan: true }));
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.t === "welcome") { console.log("WebSocket: welcome received"); clearTimeout(timer); ws.close(); resolve(true); }
  };
  ws.onerror = () => { console.log("WebSocket: error"); clearTimeout(timer); resolve(false); };
});
process.exit(ok ? 0 : 1);

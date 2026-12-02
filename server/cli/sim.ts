// Fake phone: walks a route, sends fixes + tile requests over the real WebSocket, and logs how long each tile takes
// relative to when the walker actually enters it.
//   bun run sim                 # 1.4 m/s real time
//   bun run sim --speed 10      # 10x faster
//   bun run sim --url wss://<host>/ws
import { researchTimeSeconds, RESEARCH_TIME_S, tileIdAt, tilesWanted } from "@shared/geo";
import { researchPlan } from "@shared/researchPlan";
import type { ServerMsg } from "@shared/types";
import { COPENHAGEN_ROUTE, pointAlong, routeLength } from "./route";

const args = Object.fromEntries(
  process.argv.slice(2).reduce<string[][]>((acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const SPEED = Number(args.speed || 1);
const URL_ = args.url || `ws://localhost:${process.env.PORT || 8787}/ws`;
const WALK = 1.4;
const TICK = 1000;

const route = COPENHAGEN_ROUTE;
const total = routeLength(route);
console.log(`route: ${route.name}, ${Math.round(total)} m, ~${Math.round(total / WALK / 60)} min at walking pace, sim speed ${SPEED}x`);

const requested = new Map<string, number>();
const firstDraft = new Map<string, number>();
const final = new Map<string, number>();
const entered = new Map<string, number>();
let currentTile = "";

const ws = new WebSocket(URL_);
const t0 = Date.now();
let researchTimeS = RESEARCH_TIME_S;
const rel = (t: number) => ((t - t0) / 1000).toFixed(1).padStart(6) + "s";

ws.onopen = () => {
  ws.send(JSON.stringify({ t: "hello", device_id: "sim-" + Math.random().toString(36).slice(2, 6), tile_plan: true }));
  let walked = 0;
  let lastPlan: string[] = [];
  const timer = setInterval(() => {
    walked += WALK * SPEED * (TICK / 1000);
    const { pos, heading, done } = pointAlong(route, walked);
    const fix = { ...pos, acc: 8, heading, speed: WALK * SPEED, ts: Date.now() };
    ws.send(JSON.stringify({ t: "fix", ...fix }));
    const tile = tileIdAt(pos.lat, pos.lng);
    if (tile !== currentTile) {
      currentTile = tile;
      entered.set(tile, Date.now());
      const f = final.get(tile);
      const d = firstDraft.get(tile);
      const state = f ? "READY" : d ? "draft only" : "NOTHING YET";
      console.log(`${rel(Date.now())}  ENTER ${tile.padEnd(14)} ${state}`);
    }
    const wanted = tilesWanted(fix, researchTimeS);
    const plan = researchPlan(tile, wanted.map((r) => r.tileId), (id) => final.has(id));
    if (plan.length !== lastPlan.length || plan.some((id, i) => id !== lastPlan[i])) {
      lastPlan = plan;
      for (const id of plan) {
        if (!requested.has(id)) {
          requested.set(id, Date.now());
          const reason = wanted.find((r) => r.tileId === id)?.reason ?? "current";
          console.log(`${rel(Date.now())}  plan  ${id.padEnd(14)} (${reason})`);
        }
      }
      ws.send(JSON.stringify({ t: "tile_plan", tile_ids: plan }));
    }
    if (done) {
      clearInterval(timer);
      setTimeout(report, 5000);
    }
  }, TICK);
};

ws.onmessage = (ev) => {
  const m = JSON.parse(String(ev.data)) as ServerMsg;
  const now = Date.now();
  if (m.t === "welcome") {
    researchTimeS = researchTimeSeconds(m.research_time_s);
    return;
  }
  if (m.t === "tile_ready") {
    const map = m.guide.draft ? firstDraft : final;
    if (!map.has(m.tile_id)) {
      map.set(m.tile_id, now);
      const since = ((now - (requested.get(m.tile_id) ?? now)) / 1000).toFixed(1);
      console.log(`${rel(now)}  ${m.guide.draft ? "draft" : "FINAL"} ${m.tile_id.padEnd(14)} +${since}s  ${m.guide.places.length} places  "${m.guide.summary.slice(0, 70)}"`);
    }
  } else if (m.t === "tile_status" && (m.state === "failed" || m.state === "cached")) {
    console.log(`${rel(now)}  ${m.state.padEnd(5)} ${m.tile_id} ${m.detail ?? ""}`);
  } else if (m.t === "error") {
    console.log("server error:", m.message);
  }
};
ws.onclose = (e) => console.log("socket closed", e.code, e.reason);

function report() {
  console.log("\nper tile you walked into: was the guide ready when you arrived?");
  for (const [tile, t] of entered) {
    const f = final.get(tile);
    const d = firstDraft.get(tile);
    const fmt = (x?: number) => (x == null ? "  never" : `${((x - t) / 1000).toFixed(1).padStart(6)}s`);
    console.log(`  ${tile.padEnd(14)} draft ${fmt(d)}   final ${fmt(f)}   (negative = ready before you arrived)`);
  }
  setTimeout(() => process.exit(0), Number(args.linger || 0) * 1000);
}

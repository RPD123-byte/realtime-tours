import { researchPlan } from "../../shared/researchPlan";
import { guideHash } from "../../shared/guideHash";
import { activeAreaId, areaIdAt, areaRequests, getArea, registerAreas } from "../../shared/areas";
import { recordDiagnostic, startDiagnostics } from "./diagnostics";
import { cacheGuide, cachedGuides, deviceId } from "./cache";
import { useSyncExternalStore } from "react";
import { tilesWanted, TRIGGER, RESEARCH_TIME_S, researchTimeSeconds, type Fix } from "../../shared/geo";
import type { RouteStep, ServerMsg, TileGuide, TileState } from "../../shared/types";

import { getHttpBase, getServerUrl, resolveServerUrl } from "./serverUrl";
export { getServerUrl };
/** Apple Look Around snapshot of an Apple Maps place, rendered by the Mac on first request. */
export function lookAroundUrl(placeId: string): string | undefined {
  const m = placeId.match(/^apple:([A-Za-z0-9]{6,64})$/);
  return m ? `${getHttpBase()}/img/apple/${m[1]}.jpg` : undefined;
}
let DEVICE_ID = "phone-" + Math.random().toString(36).slice(2, 12);
let hydrated = false;
let researchTimeS = RESEARCH_TIME_S;
let supportsPlans = false;
let catalogReady = false;
let lastPlan: string[] = [];
let catalogTimer: ReturnType<typeof setTimeout> | undefined;
let planRetryTimer: ReturnType<typeof setTimeout> | undefined;
const RE_REQUEST_MS = 10 * 60 * 1000;

export type Conn = "connecting" | "open" | "closed";
export type TileInfo = { guide?: TileGuide; state?: TileState; detail?: string; requestedAt?: number; readyAt?: number; eta_s?: number };

export type LogEntry = { id: number; text: string };
type State = {
  conn: Conn;
  fix: Fix | null;
  /** accuracy (m) of the latest fix too rough to use, while there is no usable one: shown instead of "waiting" */
  roughAcc?: number | null;
  tileId: string | null;
  enteredAt: number | null;
  tiles: Record<string, TileInfo>;
  log: LogEntry[];
};

let state: State = { conn: "connecting", fix: null, tileId: null, enteredAt: null, tiles: {}, log: [] };
let logSeq = 0;
const subs = new Set<() => void>();
function set(p: Partial<State>) {
  state = { ...state, ...p };
  subs.forEach((s) => s());
}
function patchTile(id: string, p: Partial<TileInfo>) {
  set({ tiles: { ...state.tiles, [id]: { ...state.tiles[id], ...p } } });
}
function log(line: string) {
  recordDiagnostic("app.log", { line, fix: state.fix, tileId: state.tileId });
  const t = new Date().toLocaleTimeString("en-GB");
  set({ log: [{ id: ++logSeq, text: `${t} ${line}` }, ...state.log].slice(0, 60) });
}

const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
/** Subscribe to a slice of store state. `sel` must return a primitive or a referentially stable value (never a fresh object/array). */
export function useStore<T>(sel: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => sel(state));
}
export const getState = () => state;
/** Called synchronously whenever the active block's guide changes (runs even while backgrounded). */
export function onGuide(fn: (fix: Fix | null, guide: TileGuide | undefined) => void): () => void {
  let last = state.tileId ? state.tiles[state.tileId]?.guide : undefined;
  const check = () => {
    const cur = state.tileId ? state.tiles[state.tileId]?.guide : undefined;
    if (cur === last) return;
    last = cur;
    fn(state.fix, cur);
  };
  subs.add(check);
  return () => { subs.delete(check); };
}

// ---------------------------------------------------------------- socket
let ws: WebSocket | null = null;
let backoff = 1000;
const sentAt = new Map<string, number>();

function send(o: object): boolean {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(o));
  return true;
}

let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let stopped = true;
let connGen = 0;
export function disconnect() {
  stopped = true;
  connGen++;
  clearTimeout(reconnectTimer);
  clearTimeout(catalogTimer);
  clearTimeout(planRetryTimer); planRetryTimer = undefined;
  lastPlan = [];
  const old = ws;
  ws = null;
  old?.close();
  set({ conn: "closed" });
}

export function reconnect() {
  disconnect();
  backoff = 1000;
  connect();
}

export function connect() {
  if (!hydrated) {
    hydrated = true;
    try {
      DEVICE_ID = deviceId();
      const tiles = { ...state.tiles };
      for (const guide of cachedGuides()) {
        if (guide.area) registerAreas([guide.area]);
        tiles[guide.tile_id] = { guide, state: guide.draft ? undefined : "cached" };
      }
      set({ tiles });
    } catch { log("Local cache unavailable; guides will still work online"); }
  }
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  stopped = false;
  clearTimeout(reconnectTimer);
  set({ conn: "connecting" });
  const gen = ++connGen;
  void resolveServerUrl().then((url) => {
    if (stopped || gen !== connGen) return;
    startDiagnostics(getHttpBase());
    const sock = new WebSocket(url);
    ws = sock;
    sock.onopen = () => {
      if (ws !== sock) return;
      backoff = 1000;
      set({ conn: "open" });
      supportsPlans = false; catalogReady = false; lastPlan = [];
      send({ t: "hello", tile_plan: true, device_id: DEVICE_ID, app_version: "0.1.0", tile_id: state.tileId ?? undefined });
      sentAt.clear(); // re-ask for anything not final after a reconnect
      if (state.fix) {
        send({ t: "fix", ...state.fix });
        requestFor(state.fix);
      }
    };
    sock.onmessage = (ev) => {
      if (ws !== sock) return;
      try { onMessage(JSON.parse(String(ev.data)) as ServerMsg); }
      catch { recordDiagnostic("socket.invalid_message", { chars: String(ev.data).length }); log("Ignored an invalid server message"); }
    };
    sock.onclose = (ev) => {
      if (ws !== sock) return;
      set({ conn: "closed" });
      ws = null;
      if (stopped || ev.code === 4001) return;
      reconnectTimer = setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 15_000);
    };
    sock.onerror = () => {};
  });
}

// Walking routes come from Apple Maps on the server (the narrator asks for one when a narrative hands off to a nearby place).
const routeWaiters = new Map<string, (steps: RouteStep[] | null) => void>();
let routeSeq = 0;
export function requestRoute(from: { lat: number; lng: number }, to: { lat: number; lng: number }): Promise<RouteStep[] | null> {
  const id = `r${++routeSeq}`;
  return new Promise((resolve) => {
    if (!send({ t: "route_request", id, from: { lat: from.lat, lng: from.lng }, to: { lat: to.lat, lng: to.lng } })) return resolve(null);
    const timer = setTimeout(() => { routeWaiters.delete(id); resolve(null); }, 10_000);
    routeWaiters.set(id, (steps) => { clearTimeout(timer); routeWaiters.delete(id); resolve(steps); });
  });
}

function onMessage(m: ServerMsg) {
  if (m.t === "welcome") {
    researchTimeS = researchTimeSeconds(m.research_time_s);
    supportsPlans = m.tile_plan === true;
    if (supportsPlans) {
      clearTimeout(catalogTimer);
      catalogTimer = setTimeout(() => { catalogReady = true; if (state.fix) requestFor(state.fix); }, 1500);
    }
    if (state.fix) requestFor(state.fix);
    return;
  }
  if (m.t === "areas") {
    catalogReady = true; clearTimeout(catalogTimer);
    registerAreas(m.areas);
    if (state.fix) handleFix(state.fix, false);
    return;
  }
  if (m.t === "route") { routeWaiters.get(m.id)?.(m.steps); return; }
  if (m.t === "story_part") {
    // a part of the narrative, sent the moment it was written: add it so the narrator can start on it
    const g = state.tiles[m.tile_id]?.guide;
    if (!g) return;
    const parts = [...(g.story ?? [])];
    parts[m.index] = m.part;
    patchTile(m.tile_id, { guide: { ...g, story: parts, streaming: true } });
    if (m.index === 0) log(`story ${m.tile_id} first part`);
    return;
  }
  if (m.t === "tile_ready") {
    if (m.guide.area) registerAreas([m.guide.area]);
    const prev = state.tiles[m.tile_id]?.guide;
    // a guide update sent mid-stream (the quick guide re-sent) doesn't carry the parts streamed so far: keep them
    if (prev?.streaming && !m.guide.story?.length && prev.story?.length) {
      m = { ...m, guide: { ...m.guide, story: prev.story, streaming: true } };
    }
    if (prev && (prev.content_version ?? 0) >= (m.guide.content_version ?? 0) && !prev.draft && m.guide.draft) return;
    try { cacheGuide(m.guide); } catch { /* online guide remains usable */ }
    const req = state.tiles[m.tile_id]?.requestedAt;
    patchTile(m.tile_id, { guide: m.guide, state: m.guide.draft ? state.tiles[m.tile_id]?.state : "cached", readyAt: Date.now() });
    const ms = req ? Date.now() - req : 0;
    // a new guide for a block: one of the two things still logged (with faults); a summary, never the guide itself
    recordDiagnostic("guide.ready", { tile_id: m.tile_id, draft: !!m.guide.draft, content_version: m.guide.content_version,
      places: m.guide.places.length, story: m.guide.story?.length ?? 0, ms });
    log(`${m.guide.draft ? "quick" : "full "} ${m.tile_id} in ${(ms / 1000).toFixed(1)}s (${m.guide.places.length} places)`);
    if (supportsPlans && !m.guide.draft && state.fix) requestFor(state.fix);
  } else if (m.t === "tile_status") {
    patchTile(m.tile_id, { state: m.state, detail: m.detail, eta_s: m.eta_s });
    if (m.state === "failed") {
      sentAt.set(m.tile_id, Date.now() - RE_REQUEST_MS + 30_000);
      if (supportsPlans && !planRetryTimer) planRetryTimer = setTimeout(() => {
        planRetryTimer = undefined;
        lastPlan = [];
        if (state.fix) requestFor(state.fix);
      }, 30_000);
      recordDiagnostic("tile.failed", { tile_id: m.tile_id, detail: m.detail });
      log(`failed ${m.tile_id}: ${m.detail ?? ""}`);
    }
  } else if (m.t === "error") {
    recordDiagnostic("server.error", { message: m.message });
    log(`server: ${m.message}`);
  }
}

// ---------------------------------------------------------------- fixes -> tile requests
const hashes = new WeakMap<object, string>(); // guide object -> guideHash, worked out once per guide
/** The guides held for these blocks, by fingerprint: the server skips sending them again. */
function heldGuides(ids: string[]): Record<string, string> {
  const have: Record<string, string> = {};
  for (const id of ids) {
    const g = state.tiles[id]?.guide;
    if (!g || g.streaming) continue; // a guide still being streamed in was merged here: its bytes differ
    let h = hashes.get(g);
    if (!h) { h = guideHash(g); hashes.set(g, h); }
    have[id] = h;
  }
  return have;
}
function requestFor(fix: Fix) {
  // Offline, every fix used to try every block again (a failed send marks nothing as asked): up to ~2,000 attempts a
  // minute on 25 Nov. Nothing can be asked now; the socket's open handler asks for all of it once it's back.
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const requests = getArea(areaIdAt(fix)) ? areaRequests(fix, fix.heading, fix.speed, state.tileId, researchTimeS)
    .map(tileId => ({ tileId, priority: tileId === state.tileId ? "high" as const : "normal" as const })) : tilesWanted(fix, researchTimeS);
  if (supportsPlans) {
    if (!catalogReady || !state.tileId) return;
    const ids = researchPlan(state.tileId, requests.map(r => r.tileId), id => {
      const g = state.tiles[id]?.guide;
      return !!g && !g.draft && g.discovery_complete !== false;
    });
    if (ids.length === lastPlan.length && ids.every((id,i) => id === lastPlan[i])) return;
    if (send({ t: "tile_plan", tile_ids: ids, have: heldGuides(ids) })) {
      for (const id of lastPlan) if (!ids.includes(id)) sentAt.delete(id);
      lastPlan = ids;
      for (const id of ids) if (!state.tiles[id]?.requestedAt) patchTile(id, { requestedAt: Date.now() });
    }
    return;
  }
  for (const r of requests) {
    const info = state.tiles[r.tileId];
    if (info?.guide && !info.guide.draft && info.guide.discovery_complete !== false) continue;
    const last = sentAt.get(r.tileId);
    if (last && Date.now() - last < RE_REQUEST_MS) continue;
    if (send({ t: "tile_request", tile_id: r.tileId, priority: r.priority })) {
      sentAt.set(r.tileId, Date.now());
      if (!info?.requestedAt) patchTile(r.tileId, { requestedAt: Date.now() });
    }
  }
}

let lastFixSent = 0;
let fixSendMs = 10_000; // set by the pace: every 5 s on a bike, 10 s walking, 30 s standing (it was every 3 s)
/** How often your position goes to the server (the research plan is still worked out on every fix, on the phone). */
export function setFixSendMs(ms: number) { fixSendMs = ms; }
export function handleFix(fix: Fix, sendPosition = true): boolean {
  if (!Number.isFinite(fix.lat) || !Number.isFinite(fix.lng) || Math.abs(fix.lat) >= 90 || Math.abs(fix.lng) > 180 ||
    (fix.acc != null && (!Number.isFinite(fix.acc) || fix.acc > TRIGGER.maxAccM))) {
    if (!state.fix && fix.acc != null && Number.isFinite(fix.acc)) set({ roughAcc: Math.round(fix.acc) });
    return false;
  }
  const tileId = activeAreaId(fix, state.tileId);
  if (tileId !== state.tileId) {
    set({ fix, tileId, enteredAt: Date.now() });
    const info = state.tiles[tileId];
    log(`enter ${tileId} — ${info?.guide ? (info.guide.draft ? "quick guide ready" : "full guide ready") : "nothing yet"}`);
    // standing in it now: bump to high priority even if it was prefetched earlier
    if (!supportsPlans && (!info?.guide || info.guide.draft || info.guide.discovery_complete === false)) {
      if (send({ t: "tile_request", tile_id: tileId, priority: "high" })) {
        sentAt.set(tileId, Date.now());
        if (!info?.requestedAt) patchTile(tileId, { requestedAt: Date.now() });
      }
    }
  } else set({ fix });
  requestFor(fix);
  if (sendPosition && Date.now() - lastFixSent > fixSendMs) {
    lastFixSent = Date.now();
    send({ t: "fix", lat: fix.lat, lng: fix.lng, acc: fix.acc, heading: fix.heading, speed: fix.speed, ts: fix.ts });
  }
  return true;
}

import { cacheGuide, cachedGuides, deviceId } from "./cache";
import Constants from "expo-constants";
import { useSyncExternalStore } from "react";
import { distanceM, tileIdAt, tilesWanted, TRIGGER, type Fix } from "../../shared/geo";
import type { ServerMsg, TileGuide, TileState } from "../../shared/types";
import { MAP_SOURCE } from "./mapSource";

const extra = (Constants.expoConfig?.extra ?? {}) as { serverUrl?: string; token?: string };
export const SERVER_URL = extra.serverUrl ?? "ws://localhost:8787/ws";
const TOKEN = extra.token ?? "";
const HTTP_BASE = SERVER_URL.replace(/^ws/, "http").replace(/\/ws$/, "");
/** Apple Look Around snapshot of an Apple Maps place, rendered by the Mac on first request. */
export function lookAroundUrl(placeId: string): string | undefined {
  const m = placeId.match(/^apple:([A-Za-z0-9]{6,64})$/);
  return m ? `${HTTP_BASE}/img/apple/${m[1]}.jpg?token=${encodeURIComponent(TOKEN)}` : undefined;
}
let DEVICE_ID = "phone-" + Math.random().toString(36).slice(2, 12);
let hydrated = false;
const RE_REQUEST_MS = 10 * 60 * 1000;

export type Conn = "connecting" | "open" | "closed";
export type TileInfo = { guide?: TileGuide; state?: TileState; detail?: string; requestedAt?: number; readyAt?: number; eta_s?: number };

type State = {
  conn: Conn;
  fix: Fix | null;
  tileId: string | null;
  enteredAt: number | null;
  tiles: Record<string, TileInfo>;
  log: string[];
};

let state: State = { conn: "connecting", fix: null, tileId: null, enteredAt: null, tiles: {}, log: [] };
const subs = new Set<() => void>();
function set(p: Partial<State>) {
  state = { ...state, ...p };
  subs.forEach((s) => s());
}
function patchTile(id: string, p: Partial<TileInfo>) {
  set({ tiles: { ...state.tiles, [id]: { ...state.tiles[id], ...p } } });
}
function log(line: string) {
  const t = new Date().toLocaleTimeString("en-GB");
  set({ log: [`${t} ${line}`, ...state.log].slice(0, 60) });
}

export function useStore<T>(sel: (s: State) => T): T {
  return useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, () => sel(state));
}
export const getState = () => state;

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
export function disconnect() {
  stopped = true;
  clearTimeout(reconnectTimer);
  const old = ws;
  ws = null;
  old?.close();
  set({ conn: "closed" });
}

export function connect() {
  if (!hydrated) {
    hydrated = true;
    try {
      DEVICE_ID = deviceId();
      const tiles = { ...state.tiles };
      for (const guide of cachedGuides()) tiles[guide.tile_id] = { guide, state: guide.draft ? undefined : "cached" };
      set({ tiles });
    } catch { log("Local cache unavailable; guides will still work online"); }
  }
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  stopped = false;
  clearTimeout(reconnectTimer);
  set({ conn: "connecting" });
  const sock = new WebSocket(SERVER_URL);
  ws = sock;
  sock.onopen = () => {
    if (ws !== sock) return;
    backoff = 1000;
    set({ conn: "open" });
    send({ t: "hello", device_id: DEVICE_ID, token: TOKEN, app_version: "0.1.0", map_source: MAP_SOURCE, tile_id: state.tileId ?? undefined });
    sentAt.clear(); // re-ask for anything not final after a reconnect
    if (state.fix) requestFor(state.fix);
  };
  sock.onmessage = (ev) => {
    if (ws !== sock) return;
    try { onMessage(JSON.parse(String(ev.data)) as ServerMsg); }
    catch { log("Ignored an invalid server message"); }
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
}

function onMessage(m: ServerMsg) {
  if (m.t === "tile_ready") {
    if ((m.guide.place_source ?? "osm") !== MAP_SOURCE) return;
    const prev = state.tiles[m.tile_id]?.guide;
    if (prev && (prev.place_source ?? "osm") === (m.guide.place_source ?? "osm") && (prev.content_version ?? 0) >= (m.guide.content_version ?? 0) && !prev.draft && m.guide.draft) return;
    try { cacheGuide(m.guide); } catch { /* online guide remains usable */ }
    const req = state.tiles[m.tile_id]?.requestedAt;
    patchTile(m.tile_id, { guide: m.guide, state: m.guide.draft ? state.tiles[m.tile_id]?.state : "cached", readyAt: Date.now() });
    const ms = req ? Date.now() - req : 0;
    log(`${m.guide.draft ? "quick" : "full "} ${m.tile_id} in ${(ms / 1000).toFixed(1)}s (${m.guide.places.length} places)`);
  } else if (m.t === "tile_status") {
    patchTile(m.tile_id, { state: m.state, detail: m.detail, eta_s: m.eta_s });
    if (m.state === "failed") {
      sentAt.set(m.tile_id, Date.now() - RE_REQUEST_MS + 30_000);
      log(`failed ${m.tile_id}: ${m.detail ?? ""}`);
    }
  } else if (m.t === "error") {
    log(`server: ${m.message}`);
  }
}

// ---------------------------------------------------------------- fixes -> tile requests
function requestFor(fix: Fix) {
  for (const r of tilesWanted(fix)) {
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

// On-demand research for a block's second tier (places 21–70): asked once per place, when tapped or walked up to.
const LAZY_NEAR_M = 80;
const askedPlaces = new Set<string>();
export function researchPlaces(tileId: string, ids: string[]) {
  const fresh = ids.filter((id) => !askedPlaces.has(id)).slice(0, 12);
  if (!fresh.length) return;
  if (send({ t: "place_request", tile_id: tileId, place_ids: fresh })) fresh.forEach((id) => askedPlaces.add(id));
}
export function researchIfLazy(place: { id: string; tier?: string; unresearched?: boolean }) {
  const tileId = state.tileId;
  const g = tileId ? state.tiles[tileId]?.guide : undefined;
  if (!tileId || !g || g.draft || place.tier !== "lazy" || !place.unresearched) return;
  if (g.places.some((p) => p.id === place.id)) researchPlaces(tileId, [place.id]);
}

let lastFixSent = 0;
export function handleFix(fix: Fix): boolean {
  if (!Number.isFinite(fix.lat) || !Number.isFinite(fix.lng) || Math.abs(fix.lat) >= 90 || Math.abs(fix.lng) > 180 ||
    (fix.acc != null && (!Number.isFinite(fix.acc) || fix.acc > TRIGGER.maxAccM))) return false;
  const tileId = tileIdAt(fix.lat, fix.lng);
  if (tileId !== state.tileId) {
    set({ fix, tileId, enteredAt: Date.now() });
    const info = state.tiles[tileId];
    log(`enter ${tileId} — ${info?.guide ? (info.guide.draft ? "quick guide ready" : "full guide ready") : "nothing yet"}`);
    // standing in it now: bump to high priority even if it was prefetched earlier
    if (!info?.guide || info.guide.draft || info.guide.discovery_complete === false) {
      if (send({ t: "tile_request", tile_id: tileId, priority: "high" })) {
        sentAt.set(tileId, Date.now());
        if (!info?.requestedAt) patchTile(tileId, { requestedAt: Date.now() });
      }
    }
  } else set({ fix });
  requestFor(fix);
  const g = state.tiles[tileId]?.guide;
  if (g && !g.draft && (fix.acc == null || fix.acc <= 30)) {
    const near = g.places.filter((p) => p.tier === "lazy" && p.unresearched && distanceM(fix, p) <= LAZY_NEAR_M).map((p) => p.id);
    if (near.length) researchPlaces(tileId, near);
  }
  if (Date.now() - lastFixSent > 3000) {
    lastFixSent = Date.now();
    send({ t: "fix", lat: fix.lat, lng: fix.lng, acc: fix.acc, heading: fix.heading, speed: fix.speed, ts: fix.ts });
  }
  return true;
}

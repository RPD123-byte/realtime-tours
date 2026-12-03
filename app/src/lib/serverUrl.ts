import Constants from "expo-constants";
import { useSyncExternalStore } from "react";
import { resolveTailscaleHost } from "../../modules/tailscale-dns";

export const DEFAULT_TAILSCALE_HOST = "realtime-tours";

const extra = (Constants.expoConfig?.extra ?? {}) as { serverUrl?: string };
const FALLBACK_URL = extra.serverUrl || "ws://localhost:8787/ws";

let currentUrl = FALLBACK_URL;
let resolved = false;
let pendingResolve: Promise<string> | null = null;
const subs = new Set<() => void>();
const setUrl = (url: string) => {
  if (url === currentUrl) return;
  currentUrl = url;
  subs.forEach((f) => f());
};

/** Normalize a full URL or FQDN into a WebSocket URL ending in `/ws`. */
export function normalizeWsUrl(raw: string): string {
  let s = raw.trim().replace(/\/+$/, "");
  if (!/^wss?:\/\//i.test(s)) {
    if (/^https?:\/\//i.test(s)) s = s.replace(/^http/i, "ws");
    else s = `wss://${s}`;
  }
  return s.endsWith("/ws") ? s : `${s}/ws`;
}

export const getServerUrl = () => currentUrl;
export const getHttpBase = () => currentUrl.replace(/^ws(s?):/i, "http$1:").replace(/\/ws\/?$/, "");
const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
export const onServerUrlChange = (cb: () => void) => subscribe(cb);
export const useServerUrl = () => useSyncExternalStore(subscribe, getServerUrl);

/**
 * Resolve the active tour server URL automatically:
 *  1. Tailscale MagicDNS lookup for `realtime-tours` (`realtime-tours.<tailnet>.ts.net`).
 *  2. Local fallback from `app.config.ts` (`TOURS_URL` or `ws://localhost:8787/ws` for the simulator).
 */
export function resolveServerUrl(): Promise<string> {
  if (pendingResolve) return pendingResolve;
  pendingResolve = resolveTailscaleHost(DEFAULT_TAILSCALE_HOST)
    .catch(() => null)
    .then((auto) => {
      const next = auto ? normalizeWsUrl(auto) : FALLBACK_URL;
      resolved = true;
      setUrl(next);
      return next;
    })
    .finally(() => {
      pendingResolve = null;
    });
  return pendingResolve;
}

/** Wait until the initial Tailscale MagicDNS lookup has finished before making HTTP requests. */
export function ensureServerUrl(): Promise<string> {
  return resolved ? Promise.resolve(currentUrl) : resolveServerUrl();
}

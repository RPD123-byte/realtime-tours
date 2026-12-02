import Constants from "expo-constants";
import { useSyncExternalStore } from "react";
import { resolveTailscaleHost } from "../../modules/tailscale-dns";
import { getSetting, setSetting } from "./cache";

const SERVER_KEY = "server_host";
export const DEFAULT_TAILSCALE_HOST = "realtime-tours";

const extra = (Constants.expoConfig?.extra ?? {}) as { serverUrl?: string };
const FALLBACK_URL = extra.serverUrl || "ws://localhost:8787/ws";

let currentUrl = FALLBACK_URL;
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

/** True when `raw` is a bare Tailscale MagicDNS short name (e.g. "realtime-tours" or "macbook-pro-5"). */
export function isShortHost(raw: string): boolean {
  const s = raw.trim();
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(s) && s.toLowerCase() !== "localhost";
}

export const getServerUrl = () => currentUrl;
export const getHttpBase = () => currentUrl.replace(/^ws(s?):/i, "http$1:").replace(/\/ws\/?$/, "");
const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
export const useServerUrl = () => useSyncExternalStore(subscribe, getServerUrl);

/** What the user saved in Settings (a short Tailscale Mac name like "macbook-pro-5", or a full URL). */
export function getSavedServerHost(): string | null {
  try { return getSetting(SERVER_KEY); } catch { return null; }
}

/**
 * Resolve the active tour server URL:
 *  1. Saved setting in SQLite (short Tailscale host expanded via MagicDNS, or full URL/FQDN).
 *  2. Automatic Tailscale MagicDNS discovery for `realtime-tours` (works with zero config on any tailnet).
 *  3. Build-time default from `app.config.ts` (auto-detected Mac Tailscale hostname, `TOURS_URL`, or localhost).
 */
export async function resolveServerUrl(): Promise<string> {
  const saved = getSavedServerHost()?.trim();
  if (saved) {
    if (isShortHost(saved)) {
      const fqdn = await resolveTailscaleHost(saved);
      const next = fqdn ? normalizeWsUrl(fqdn) : FALLBACK_URL;
      setUrl(next);
      return next;
    }
    const next = normalizeWsUrl(saved);
    setUrl(next);
    return next;
  }

  const auto = await resolveTailscaleHost(DEFAULT_TAILSCALE_HOST);
  if (auto) {
    const next = normalizeWsUrl(auto);
    setUrl(next);
    return next;
  }

  setUrl(FALLBACK_URL);
  return FALLBACK_URL;
}

/** Save a Tailscale Mac name (e.g. "macbook-pro-5") or full URL, or pass null/"" to return to automatic discovery. */
export async function saveServerHost(raw: string | null): Promise<{ ok: boolean; url?: string; error?: string }> {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    try { setSetting(SERVER_KEY, null); } catch { /* in-memory only */ }
    const url = await resolveServerUrl();
    return { ok: true, url };
  }
  if (isShortHost(trimmed)) {
    const fqdn = await resolveTailscaleHost(trimmed);
    if (!fqdn) {
      return { ok: false, error: `Could not find "${trimmed}" on Tailscale. Make sure Tailscale is turned on in the Tailscale app.` };
    }
    try { setSetting(SERVER_KEY, trimmed); } catch { /* in-memory only */ }
    const url = normalizeWsUrl(fqdn);
    setUrl(url);
    return { ok: true, url };
  }
  const url = normalizeWsUrl(trimmed);
  try { new URL(url); } catch { return { ok: false, error: "Enter a Tailscale Mac name (like macbook-pro-5) or a valid URL." }; }
  try { setSetting(SERVER_KEY, trimmed); } catch { /* in-memory only */ }
  setUrl(url);
  return { ok: true, url };
}

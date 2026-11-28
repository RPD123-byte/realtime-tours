import Constants from "expo-constants";

const extra = (Constants.expoConfig?.extra ?? {}) as { serverUrl?: string };
/** The Mac's socket (the Cloudflare tunnel in builds, localhost in development). */
export const SERVER_URL = extra.serverUrl ?? "ws://localhost:8787/ws";
/** The same server over HTTP: Look Around photos, telemetry, direction clips. */
export const HTTP_BASE = SERVER_URL.replace(/^ws/, "http").replace(/\/ws$/, "");

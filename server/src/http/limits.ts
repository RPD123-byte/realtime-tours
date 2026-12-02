import type { RateLimitConfig } from "../config";

// No sign-in: anyone with the app (or its server URL) can connect, so instead of a secret the server bounds what one
// connection can cost. Writing a new block's story is the expensive part (Claude); a cached block is always served.
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MINUTE = 60_000;

export const LIMITS: RateLimitConfig = {
  newTilesPerIpHour: Number(process.env.NEW_TILES_PER_IP_HOUR || 80),
  newTilesPerDay: Number(process.env.NEW_TILES_PER_DAY || 500),
  routesPerIpMinute: Number(process.env.ROUTES_PER_IP_MINUTE || 20),
  imagesPerIpMinute: Number(process.env.IMAGES_PER_IP_MINUTE || 240),
  speechPerIpMinute: Number(process.env.SPEECH_PER_IP_MINUTE || 120),
  speechRendersPerIpHour: Number(process.env.SPEECH_RENDERS_PER_IP_HOUR || 900),
};

/** Sliding-window counter: `take(key)` is false once `max` uses fell in the last `windowMs`. */
export class Window {
  private hits = new Map<string, number[]>();

  constructor(private max: number, private windowMs: number) {}

  take(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.prune(now);
    return true;
  }

  private prune(now: number) {
    for (const [k, ts] of this.hits) {
      if (!ts.some((t) => now - t < this.windowMs)) this.hits.delete(k);
    }
  }
}

export class RateLimiter {
  private readonly tilesPerIp: Window;
  private readonly tilesPerDay: Window;
  private readonly routes: Window;
  private readonly images: Window;
  private readonly speechRequests: Window;
  private readonly speechRenders: Window;

  constructor(config: RateLimitConfig = LIMITS) {
    this.tilesPerIp = new Window(config.newTilesPerIpHour, HOUR);
    this.tilesPerDay = new Window(config.newTilesPerDay, DAY);
    this.routes = new Window(config.routesPerIpMinute, MINUTE);
    this.images = new Window(config.imagesPerIpMinute, MINUTE);
    this.speechRequests = new Window(config.speechPerIpMinute, MINUTE);
    this.speechRenders = new Window(config.speechRendersPerIpHour, HOUR);
  }

  allowNewTile(ip: string, now = Date.now()): boolean {
    return this.tilesPerIp.take(ip, now) && this.tilesPerDay.take("all", now);
  }

  allowRoute(ip: string, now = Date.now()): boolean {
    return this.routes.take(ip, now);
  }

  allowImage(ip: string, now = Date.now()): boolean {
    return this.images.take(ip, now);
  }

  allowSpeech(ip: string, now = Date.now()): boolean {
    return this.speechRequests.take(ip, now);
  }

  allowSpeechRender(ip: string, now = Date.now()): boolean {
    return this.speechRenders.take(ip, now);
  }
}

/** The caller's address: Tailscale Serve's appended X-Forwarded-For address when present, else the socket's. */
export function clientIp(req: Request, socketIp: string | undefined): string {
  return req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || socketIp || "unknown";
}

/** Only requests made on this Mac itself: loopback, and not forwarded by Tailscale Serve. */
export function isLocal(req: Request, socketIp: string | undefined): boolean {
  const loopback = socketIp === "127.0.0.1" || socketIp === "::1" || socketIp === "::ffff:127.0.0.1";
  return loopback && !req.headers.has("x-forwarded-for") && ![...req.headers.keys()].some((h) => h.startsWith("tailscale-"));
}

// No sign-in: anyone with the app (or its server URL) can connect, so instead of a secret the server bounds what one
// connection can cost. Writing a new block's story is the expensive part (Claude); a cached block is always served.
//  - per client IP: new blocks per hour (a walker asks for the block they're on and its neighbours, a few per minute)
//  - for the whole server: new blocks per day, whatever the IPs
//  - per client IP: walking directions and Look Around photos per minute
//  - per client IP: narration audio requests per minute, and sentences rendered for it per hour
// The debug endpoints (they show where devices are) only answer on this Mac, never through the tunnel.

export const LIMITS = {
  newTilesPerIpHour: Number(process.env.NEW_TILES_PER_IP_HOUR || 80),
  newTilesPerDay: Number(process.env.NEW_TILES_PER_DAY || 500),
  routesPerIpMinute: Number(process.env.ROUTES_PER_IP_MINUTE || 20),
  imagesPerIpMinute: Number(process.env.IMAGES_PER_IP_MINUTE || 240),
  speechPerIpMinute: Number(process.env.SPEECH_PER_IP_MINUTE || 120), // requests for narration audio
  speechRendersPerIpHour: Number(process.env.SPEECH_RENDERS_PER_IP_HOUR || 900), // sentences not kept yet (a GPU render each)
};

/** Sliding-window counter: `take(key)` is false once `max` uses fell in the last `windowMs`. */
export class Window {
  private hits = new Map<string, number[]>();
  constructor(private max: number, private windowMs: number) {}
  take(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max) { this.hits.set(key, recent); return false; }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 10_000) this.prune(now); // forget idle clients
    return true;
  }
  private prune(now: number) {
    for (const [k, ts] of this.hits) if (!ts.some((t) => now - t < this.windowMs)) this.hits.delete(k);
  }
}

const HOUR = 3_600_000, DAY = 24 * HOUR, MINUTE = 60_000;
const tilesPerIp = new Window(LIMITS.newTilesPerIpHour, HOUR);
const tilesPerDay = new Window(LIMITS.newTilesPerDay, DAY);
const routes = new Window(LIMITS.routesPerIpMinute, MINUTE);
const images = new Window(LIMITS.imagesPerIpMinute, MINUTE);
const speechRequests = new Window(LIMITS.speechPerIpMinute, MINUTE);
const speechRenders = new Window(LIMITS.speechRendersPerIpHour, HOUR);

/** May this client start writing a new block? Counts against both its hourly and the server's daily budget. */
export function allowNewTile(ip: string, now = Date.now()): boolean {
  return tilesPerIp.take(ip, now) && tilesPerDay.take("all", now);
}
export const allowRoute = (ip: string) => routes.take(ip);
export const allowImage = (ip: string) => images.take(ip);
export const allowSpeech = (ip: string) => speechRequests.take(ip);
export const allowSpeechRender = (ip: string) => speechRenders.take(ip);

/** The caller's address: the tunnel's X-Forwarded-For when it came through ngrok, else the socket's. */
export function clientIp(req: Request, socketIp: string | undefined): string {
  return req.headers.get("cf-connecting-ip")?.trim() || req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || socketIp || "unknown";
}

/** Only requests made on this Mac itself: loopback, and not forwarded by the tunnel (ngrok or Cloudflare). */
export function isLocal(req: Request, socketIp: string | undefined): boolean {
  const loopback = socketIp === "127.0.0.1" || socketIp === "::1" || socketIp === "::ffff:127.0.0.1";
  return loopback && !req.headers.has("x-forwarded-for") && ![...req.headers.keys()].some((h) => h.startsWith("ngrok-") || h.startsWith("cf-"));
}

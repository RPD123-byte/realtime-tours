import { statSync } from "node:fs";
import { tileBounds } from "../../shared/geo";
import { toPlace, type OsmPlace } from "./osm";
import type { Icon } from "../../shared/types";

export type ApplePlace = { id: string; name: string; lat: number; lng: number; category: string; website?: string; phone?: string; address?: string; mapURL: string };
const source = new URL("../../scripts/apple-places.swift", import.meta.url).pathname;
const binary = new URL("../data/apple-places", import.meta.url).pathname;
let built: Promise<void> | undefined;
const pending = new Map<string, Promise<{ places: OsmPlace[]; areaCached: boolean; complete: boolean }>>();
const cache = new Map<string, { places: OsmPlace[]; at: number }>();

export function appleToPlace(p: ApplePlace): OsmPlace {
  const kind = p.category.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  const amenity = /restaurant|food market/.test(kind) ? "restaurant" : /cafe|coffee/.test(kind) ? "cafe" : /brewery|nightlife|bar|winery/.test(kind) ? "bar" : undefined;
  const tags: Record<string, string> = { name: p.name, description: `${p.name} is listed in Apple Maps as ${kind}.`, apple_maps_url: p.mapURL, apple_category: p.category };
  if (amenity) tags.amenity = amenity;
  else if (/store|shop|market/.test(kind)) tags.shop = kind.replaceAll(" ", "_");
  if (p.website) tags.website = p.website;
  if (p.phone) tags["contact:phone"] = p.phone;
  if (p.address) tags["addr:full"] = p.address;
  const icon: Icon = amenity === "restaurant" ? "food" : amenity === "cafe" ? "coffee" : amenity === "bar" ? "bar"
    : /museum/.test(kind) ? "museum" : /park|garden|beach|forest/.test(kind) ? "park" : /theater|theatre|cinema/.test(kind) ? "theatre"
    : /library/.test(kind) ? "library" : /church|religious/.test(kind) ? "church" : /castle|palace/.test(kind) ? "castle"
    : /art|gallery/.test(kind) ? "art" : /store|shop|market/.test(kind) ? "shop" : "pin";
  // Uncategorised Apple listings are mostly offices, sole traders and housing associations: keep them, rank them last.
  const score = ["museum", "church", "castle", "art"].includes(icon) ? 4 : ["food", "coffee", "bar"].includes(icon) ? 2 : icon === "pin" ? -2 : 0;
  return { ...toPlace({ id: p.id, lat: p.lat, lng: p.lng, tags }), kind: `apple=${kind}`, icon, score };
}

const norm = (n: string) => n.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/^the\s+/, "").replace(/[^a-z0-9æøå]+/g, " ").trim();

/** Apple listings carry no Wikidata link, so borrow it from a same-named OSM feature nearby (gives landmarks real photos and Wikipedia facts). */
export function borrowOsmLinks(places: OsmPlace[], raw: { lat: number; lng: number; tags: Record<string, string> }[]) {
  const linked = raw.filter((r) => r.tags.wikidata || r.tags.wikipedia);
  for (const p of places) {
    if (p.tags.wikidata || p.tags.wikipedia) continue;
    const key = norm(p.name);
    const match = linked.find((r) => ["name", "name:en", "name:da", "official_name", "alt_name", "old_name"]
      .some((k) => r.tags[k] && norm(r.tags[k]) === key)
      && Math.abs(r.lat - p.lat) < 0.0015 && Math.abs(r.lng - p.lng) < 0.0025);
    if (!match) continue;
    if (match.tags.wikidata) p.tags.wikidata = match.tags.wikidata;
    if (match.tags.wikipedia) p.tags.wikipedia = match.tags.wikipedia;
    p.score = Math.max(p.score, 4); // a Wikipedia-notable place outranks ordinary listings
  }
  return places;
}

async function build() {
  let fresh = false;
  try { fresh = statSync(binary).mtimeMs >= statSync(source).mtimeMs; } catch { /* first run */ }
  if (fresh) return;
  if (process.platform !== "darwin") throw new Error("Apple Maps discovery requires the Mac server");
  const p = Bun.spawn(["xcrun", "swiftc", "-parse-as-library", "-swift-version", "6", "-target", `${process.arch === "arm64" ? "arm64" : "x86_64"}-apple-macos26.0`, source, "-o", binary], { stdout: "pipe", stderr: "pipe" });
  const error = await new Response(p.stderr).text();
  if (await p.exited !== 0) throw new Error(`Apple Maps helper compilation failed: ${error.slice(0, 500)}`);
}

// One MapKit search at a time (Apple throttles per app); the block a phone stands in jumps ahead of prefetches.
const waiting: { tileId: string; high: boolean; go: () => void }[] = [];
let busy = false;
function enqueue(entry: (typeof waiting)[number]) {
  const i = entry.high ? waiting.findIndex((w) => !w.high) : -1;
  waiting.splice(i < 0 ? waiting.length : i, 0, entry);
}
async function turn(tileId: string, high: boolean) {
  if (busy) await new Promise<void>((go) => enqueue({ tileId, high, go }));
  busy = true;
}
function release() { busy = false; const next = waiting.shift(); if (next) { busy = true; next.go(); } }

/** A prefetched block someone is now standing in moves to the front of the search queue. */
export function promoteApple(tileId: string) {
  const i = waiting.findIndex((w) => w.tileId === tileId && !w.high);
  if (i >= 0) enqueue({ ...waiting.splice(i, 1)[0], high: true });
}

export async function applePlacesForTile(tileId: string, high = false) {
  const saved = cache.get(tileId);
  if (saved && Date.now() - saved.at < 5 * 60_000) return { places: saved.places, areaCached: true, complete: true };
  if (!pending.has(tileId)) {
    const task = (async () => {
      await (built ??= build().catch((e) => { built = undefined; throw e; }));
      await turn(tileId, high);
      try {
        const b = tileBounds(tileId);
        const p = Bun.spawn([binary, String(b.south), String(b.west), String(b.north), String(b.east)], { stdout: "pipe", stderr: "pipe" });
        const timer = setTimeout(() => p.kill(), 180_000);
        try {
          const [out, error, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
          if (code !== 0) throw new Error(error || "Apple Maps search timed out");
          const places = (JSON.parse(out) as ApplePlace[]).map(appleToPlace).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
          cache.set(tileId, { places, at: Date.now() });
          if (cache.size > 300) cache.delete(cache.keys().next().value!);
          return { places, areaCached: false, complete: true };
        } finally { clearTimeout(timer); }
      } finally { release(); }
    })();
    pending.set(tileId, task.finally(() => pending.delete(tileId)));
  }
  return pending.get(tileId)!;
}

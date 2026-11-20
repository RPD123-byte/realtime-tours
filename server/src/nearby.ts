import type { Handoff } from "../../shared/types";
import { HANDOFF_PREFIX } from "../../shared/types";
import { distanceM, tileBounds, tileCenter, tileIdAt } from "../../shared/geo";
import { placesInBox } from "./db";
import { toPlace, UA } from "./osm";
import { appleToPlace } from "./apple-places";
import { notability } from "./notability";

// The most notable places in the blocks around a block, up to RINGS blocks away (a 7×7 grid minus the block itself).
// The narrative may point the walker to one of them ("There will be more action at X."). The model only ever sees names
// and what they are: which way to go is worked out on the phone, from Apple Maps directions and the compass.
export const RINGS = 3;
export const PER_BLOCK = 3;
const MIN_SCORE = 15; // the same bar the phone uses for narrating a place
const SAME_PLACE_M = 40;

export type Nearby = { name: string; about: string; blocks_away: number; lat: number; lng: number; tile_id: string };

function neighbourIds(gridId: string): { id: string; ring: number }[] {
  const [ix, iy] = gridId.split(":").map(Number);
  const out: { id: string; ring: number }[] = [];
  for (let dy = -RINGS; dy <= RINGS; dy++)
    for (let dx = -RINGS; dx <= RINGS; dx++) {
      const ring = Math.max(Math.abs(dx), Math.abs(dy));
      if (ring) out.push({ id: `${ix + dx}:${iy + dy}`, ring });
    }
  return out;
}

const firstSentence = (t?: string) => (t ?? "").replace(/\s+/g, " ").split(/(?<=[.!?])\s/)[0].slice(0, 140);

// Blocks nobody has asked for yet have no stored places. Wikipedia's geosearch covers the whole area in one call: an
// article is a cheap stand-in for "notable", and a longer article usually means more to say. Articles whose coordinates
// mark a city, region, event or the like ("Copenhagen", "Battle of Copenhagen") aren't places to walk to.
const NOT_A_PLACE_DESC = /\b(riots?|war|battle|assault|siege|bombing|attack|festival|election|municipality|metropolitan|capital|organi[sz]ation|non-profit|trade union|agency|regulatory|ministry|company|football|band|album|film)\b/i;
const NOT_A_PLACE = /^(country|state|adm\d.*|city.*|event|waterbody|river|region|forest|mountain|glacier|isle|satellite|airport)$/;
type Wiki = { name: string; about: string; lat: number; lng: number; length: number };
const wikiCache = new Map<string, { at: number; pages: Wiki[] }>();
async function wikiAround(lat: number, lng: number): Promise<Wiki[]> {
  const key = `${lat.toFixed(3)},${lng.toFixed(3)}`;
  const hit = wikiCache.get(key);
  if (hit && Date.now() - hit.at < 24 * 3600_000) return hit.pages;
  const url = `https://en.wikipedia.org/w/api.php?action=query&format=json&generator=geosearch&ggscoord=${lat}|${lng}`
    + `&ggsradius=1000&ggslimit=500&prop=coordinates|description|info&colimit=500&coprop=type|dim`;
  try {
    const j = (await (await fetch(url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(8000) })).json()) as any;
    const pages: Wiki[] = Object.values(j.query?.pages ?? {}).flatMap((p: any) => p.coordinates?.[0]
      && !NOT_A_PLACE.test(p.coordinates[0].type ?? "") && !NOT_A_PLACE_DESC.test(p.description ?? "") && !(Number(p.coordinates[0].dim) > 2000)
      ? [{ name: String(p.title).replace(/\s*\(.*\)$/, "").replace(/, [A-ZÆØÅ][a-zæøåöäü]+$/, "") /* "St. Peter's Church, Copenhagen" */, about: p.description ?? "", lat: p.coordinates[0].lat, lng: p.coordinates[0].lon, length: p.length ?? 0 }]
      : []);
    wikiCache.set(key, { at: Date.now(), pages });
    return pages;
  } catch { return []; }
}

/**
 * Top places per surrounding block: a block that's already been discovered gives its own most notable places;
 * the rest come from Wikipedia. `tileKey` is the server's cache key ("apple/3945:30990"), `gridId` the bare grid id.
 */
export async function nearbyPlaces(tileKey: string, gridId: string, own: string[] = [], { wiki = wikiAround } = {}): Promise<Nearby[]> {
  const prefix = tileKey.slice(0, tileKey.length - gridId.length);
  if (gridId.startsWith("block-")) { const c = tileCenter(gridId); gridId = tileIdAt(c.lat, c.lng); }
  const ownNames = new Set(own.map((n) => n.toLowerCase()));
  const c = tileCenter(gridId);
  const pages = await wiki(c.lat, c.lng);
  // stored places of this provider (Apple Maps or OSM ids), scored the same way as when their block was discovered
  const apple = prefix.startsWith("apple");
  const [sw, ne] = [tileBounds(`${+gridId.split(":")[0] - RINGS}:${+gridId.split(":")[1] - RINGS}`), tileBounds(`${+gridId.split(":")[0] + RINGS}:${+gridId.split(":")[1] + RINGS}`)];
  const byBlock = new Map<string, { name: string; about: string; lat: number; lng: number; score: number }[]>();
  for (const r of placesInBox(sw.south, sw.west, ne.north, ne.east)) {
    if (r.id.startsWith("apple:") !== apple) continue;
    const place = apple && r.tags.apple_category
      ? appleToPlace({ id: r.id, name: r.name, lat: r.lat, lng: r.lng, category: r.tags.apple_category, website: r.tags.website, mapURL: r.tags.apple_maps_url ?? "" })
      : toPlace({ id: r.id, lat: r.lat, lng: r.lng, tags: r.tags });
    const block = tileIdAt(r.lat, r.lng);
    const about = [r.enriched?.description, place.kind?.replace(/^apple=/, "")].find(Boolean) ?? "";
    if (!byBlock.has(block)) byBlock.set(block, []);
    byBlock.get(block)!.push({ name: r.name, about, lat: r.lat, lng: r.lng, score: notability(place, r.enriched) });
  }
  const out: Nearby[] = [];
  for (const { id, ring } of neighbourIds(gridId)) {
    // stored places worth a walk first (parking, offices and ordinary shops score too low), then Wikipedia's articles
    const stored = (byBlock.get(id) ?? []).filter((p) => p.score >= MIN_SCORE && !/^(parking|place)$/.test(p.about)).sort((a, b) => b.score - a.score);
    const wikiHere = pages.filter((p) => tileIdAt(p.lat, p.lng) === id).sort((a, b) => b.length - a.length);
    const kept: { name: string; lat: number; lng: number }[] = [];
    for (const p of [...stored, ...wikiHere]) {
      const k = p.name.toLowerCase();
      // one place often has two names (Vor Frue Kirke / Church of Our Lady): same spot, keep the first
      if (ownNames.has(k) || kept.some((q) => q.name.toLowerCase() === k || distanceM(q, p) < SAME_PLACE_M)) continue;
      kept.push(p);
      out.push({ name: p.name, about: p.about, blocks_away: ring, lat: p.lat, lng: p.lng, tile_id: id });
      if (kept.length >= PER_BLOCK) break;
    }
  }
  return out.sort((a, b) => a.blocks_away - b.blocks_away);
}

const HANDOFF_RE = new RegExp(`\\s*${HANDOFF_PREFIX.trim().replace(/ /g, "\\s+")}\\s+(.+?)[.!]?\\s*$`, "i");

/**
 * The narrative may end "There will be more action at <name>." Returns the place it means (nearest match by name from
 * the nearby list) and the text with the sentence intact, or, when the name isn't on the list, the text without it.
 */
export function parseHandoff(text: string, nearby: Nearby[], from: { lat: number; lng: number }): { text: string; handoff?: Handoff } {
  const m = HANDOFF_RE.exec(text);
  if (!m) return { text };
  const name = m[1].trim().replace(/^the\s+/i, "").toLowerCase();
  const match = nearby.filter((n) => n.name.toLowerCase() === name || n.name.toLowerCase().replace(/^the\s+/, "") === name)
    .sort((a, b) => distanceM(from, a) - distanceM(from, b))[0];
  if (!match) return { text: text.slice(0, m.index).trim() };
  return { text: `${text.slice(0, m.index).trim()} ${HANDOFF_PREFIX}${match.name}.`.trim(),
    handoff: { name: match.name, lat: match.lat, lng: match.lng, tile_id: match.tile_id } };
}

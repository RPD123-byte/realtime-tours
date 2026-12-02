import { tileBounds } from "@shared/geo";
import type { Icon } from "@shared/types";
import { toPlace, type OsmPlace } from "../geo/osm";
import { runNativeHelper } from "../media/native-runner";

export type ApplePlace = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  category: string;
  website?: string;
  phone?: string;
  address?: string;
  mapURL: string;
};

const pending = new Map<string, Promise<{ places: OsmPlace[]; areaCached: boolean; complete: boolean }>>();
const cache = new Map<string, { places: OsmPlace[]; at: number }>();

export function appleToPlace(p: ApplePlace): OsmPlace {
  const kind = p.category.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  const amenity = /restaurant|food market/.test(kind)
    ? "restaurant"
    : /cafe|coffee/.test(kind)
      ? "cafe"
      : /brewery|nightlife|bar|winery/.test(kind)
        ? "bar"
        : undefined;
  const tags: Record<string, string> = {
    name: p.name,
    description: `${p.name} is listed in Apple Maps as ${kind}.`,
    apple_maps_url: p.mapURL,
    apple_category: p.category,
  };
  if (amenity) tags.amenity = amenity;
  else if (/store|shop|market/.test(kind)) tags.shop = kind.replaceAll(" ", "_");
  if (p.website) tags.website = p.website;
  if (p.phone) tags["contact:phone"] = p.phone;
  if (p.address) tags["addr:full"] = p.address;
  const icon: Icon =
    amenity === "restaurant"
      ? "food"
      : amenity === "cafe"
        ? "coffee"
        : amenity === "bar"
          ? "bar"
          : /museum/.test(kind)
            ? "museum"
            : /park|garden|beach|forest/.test(kind)
              ? "park"
              : /theater|theatre|cinema/.test(kind)
                ? "theatre"
                : /library/.test(kind)
                  ? "library"
                  : /church|religious/.test(kind)
                    ? "church"
                    : /castle|palace/.test(kind)
                      ? "castle"
                      : /art|gallery/.test(kind)
                        ? "art"
                        : /store|shop|market/.test(kind)
                          ? "shop"
                          : "pin";
  const score = ["museum", "church", "castle", "art"].includes(icon)
    ? 4
    : ["food", "coffee", "bar"].includes(icon)
      ? 2
      : icon === "pin"
        ? -2
        : 0;
  return { ...toPlace({ id: p.id, lat: p.lat, lng: p.lng, tags }), kind: `apple=${kind}`, icon, score };
}

const norm = (n: string) =>
  n.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/^the\s+/, "").replace(/[^a-z0-9æøå]+/g, " ").trim();

/** Apple listings carry no Wikidata link, so borrow it from a same-named OSM feature nearby. */
export function borrowOsmLinks(places: OsmPlace[], raw: { lat: number; lng: number; tags: Record<string, string> }[]) {
  const linked = raw.filter((r) => r.tags.wikidata || r.tags.wikipedia);
  for (const p of places) {
    if (p.tags.wikidata || p.tags.wikipedia) continue;
    const key = norm(p.name);
    const match = linked.find(
      (r) =>
        ["name", "name:en", "name:da", "official_name", "alt_name", "old_name"].some((k) => r.tags[k] && norm(r.tags[k]) === key) &&
        Math.abs(r.lat - p.lat) < 0.0015 &&
        Math.abs(r.lng - p.lng) < 0.0025,
    );
    if (!match) continue;
    if (match.tags.wikidata) p.tags.wikidata = match.tags.wikidata;
    if (match.tags.wikipedia) p.tags.wikipedia = match.tags.wikipedia;
    p.score = Math.max(p.score, 4);
  }
  return places;
}

// One MapKit search at a time (Apple throttles per client); the block a phone stands in jumps ahead of prefetches.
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

function release() {
  busy = false;
  const next = waiting.shift();
  if (next) {
    busy = true;
    next.go();
  }
}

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
      await turn(tileId, high);
      try {
        const b = tileBounds(tileId);
        const { stdout, stderr, code } = await runNativeHelper(
          "apple-places",
          [String(b.south), String(b.west), String(b.north), String(b.east)],
          180_000,
        );
        if (code !== 0) throw new Error(stderr || "Apple Maps search timed out");
        const places = (JSON.parse(stdout) as ApplePlace[])
          .map(appleToPlace)
          .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
        cache.set(tileId, { places, at: Date.now() });
        if (cache.size > 300) cache.delete(cache.keys().next().value!);
        return { places, areaCached: false, complete: true };
      } finally {
        release();
      }
    })();
    pending.set(tileId, task.finally(() => pending.delete(tileId)));
  }
  return pending.get(tileId)!;
}

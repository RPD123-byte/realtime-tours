import type { Icon } from "@shared/types";
import type { OsmPlace } from "../geo/osm";
import type { Enriched } from "./enrich";

export const NOTABLE_N = 20;
export const LAZY_N = 50;

const CATEGORY: Partial<Record<Icon, number>> = {
  castle: 25,
  tower: 25,
  museum: 25,
  church: 20,
  monument: 20,
  statue: 15,
  art: 15,
  theatre: 15,
  library: 12,
  square: 12,
  park: 15,
  anchor: 12,
  food: 8,
  coffee: 8,
  bar: 7,
  shop: 4,
  pin: 0,
};

export function notability(p: OsmPlace, e: Enriched | undefined, sameNameCount = 1): number {
  const t = p.tags;
  let n = CATEGORY[p.icon] ?? 2;
  if (e?.sitelinks) n += Math.min(45, 11 * Math.log2(1 + e.sitelinks));
  if (e?.wikidata || t.wikidata) n += 10;
  if (e?.extract) n += 5;
  if (t.tourism === "attraction" || t.tourism === "museum" || t.tourism === "gallery" || t.tourism === "viewpoint") n += 12;
  if (t.historic) n += 8;
  if (t.heritage) n += 5;
  if (t.website || t["contact:website"]) n += 2;
  if (t.brand || t["brand:wikidata"] || sameNameCount >= 3) n -= 10;
  if (t.tourism === "hotel" || t.tourism === "hostel" || t.tourism === "information" || t.highway || t.public_transport) n -= 5;
  return Math.round(n * 10) / 10;
}

/** Score every place and sort most notable first (stable: ties keep their name order). */
export function rankByNotability(places: OsmPlace[], enr: Map<string, Enriched>) {
  const names = new Map<string, number>();
  for (const p of places) names.set(p.name.toLowerCase(), (names.get(p.name.toLowerCase()) ?? 0) + 1);
  for (const p of places) p.score = notability(p, enr.get(p.id), names.get(p.name.toLowerCase()));
  return places.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

export type Tier = "notable" | "lazy" | "minor";

export function tiersFor(places: OsmPlace[]): Map<string, Tier> {
  const ranked = [...places].sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  return new Map(ranked.map((p, i) => [p.id, i < NOTABLE_N ? "notable" : i < NOTABLE_N + LAZY_N ? "lazy" : "minor"]));
}

export function importanceOf(score: number): 1 | 2 | 3 | 4 | 5 {
  return score >= 55 ? 5 : score >= 35 ? 4 : score >= 18 ? 3 : score >= 8 ? 2 : 1;
}

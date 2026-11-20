import { getArea } from "../../shared/areas";
import { ICON_IDS } from "../../shared/icons";
import { tileBounds } from "../../shared/geo";
import type { Block, GuidePlace, Icon, TileGuide } from "../../shared/types";
import { GUIDE_VERSION } from "../../shared/types";
import type { OsmPlace } from "./osm";
import type { Enriched } from "./enrich";
import { importanceOf, tiersFor } from "./notability";

const FOODISH = new Set<Icon>(["food", "coffee", "bar"]);

function firstSentences(text: string | undefined, n: number) {
  if (!text) return "";
  const parts = text.replace(/\s+/g, " ").match(/[^.!?]+[.!?]+/g) ?? [text];
  return parts.slice(0, n).join(" ").trim();
}

function humanKind(kind: string) {
  const v = kind.split("=")[1] ?? kind;
  return v.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

function listNames(names: string[]) {
  if (names.length <= 1) return names.join("");
  return names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
}

/** Height in metres: Wikidata first, then OSM height, then OSM building:levels × 3 m. */
export function heightOf(tags: Record<string, string>, e?: Enriched): number | undefined {
  if (e?.height_m) return Math.round(e.height_m * 10) / 10;
  const h = parseFloat(tags.height ?? "");
  if (Number.isFinite(h) && h > 0 && h < 1000) return h;
  const levels = parseInt(tags["building:levels"] ?? "", 10);
  return Number.isFinite(levels) && levels > 0 && levels < 200 ? levels * 3 : undefined;
}

/** Instant version from OSM + Wikipedia only. Sent within a few seconds so the screen is never empty. */
export function buildDraft(tileId: string, osm: OsmPlace[], enr: Map<string, Enriched>): TileGuide {
  const chosen = osm;
  const tiers = tiersFor(osm);
  const places: GuidePlace[] = chosen.map((p) => {
    const e = enr.get(p.id) ?? {};
    const desc = firstSentences(e.extract, 3) || e.description || p.tags.description || humanKind(p.kind);
    return {
      id: p.id, name: p.name, lat: p.lat, lng: p.lng,
      category: humanKind(p.kind), icon: p.icon,
      tags: [humanKind(p.kind)],
      one_liner: (e.description || firstSentences(e.extract, 1) || humanKind(p.kind)).slice(0, 90),
      description: desc,
      narration: firstSentences(e.extract, 3) || `${p.name}. ${e.description ?? humanKind(p.kind)}.`,
      images: e.image ? [e.image] : [],
      sources: [e.wiki_url, p.tags.apple_maps_url, p.id.startsWith("osm:") ? `https://www.openstreetmap.org/${p.id.slice(4)}` : null].filter(Boolean) as string[],
      importance: importanceOf(p.score),
      notability: p.score, tier: tiers.get(p.id), unresearched: true, height_m: heightOf(p.tags, e),
    };
  });

  const sights = places.filter((p) => !FOODISH.has(p.icon));
  const food = places.filter((p) => FOODISH.has(p.icon));
  const top = (sights.length ? sights : places).slice(0, 3).map((p) => p.name);
  const blocks: Block[] = [];
  if (places.length === 0) {
    blocks.push({ type: "lede", text: "Nothing notable is mapped right here. Keep walking — the next block is loading.", highlight: [] });
  } else {
    blocks.push({ type: "lede", text: `Around you: ${listNames(top)}.`, highlight: top });
    if (sights.length) blocks.push({ type: "carousel", title: "Worth a look", size: "large", place_ids: sights.map((p) => p.id) });
    if (food.length) blocks.push({ type: "carousel", title: "Eat and drink", size: "small", place_ids: food.map((p) => p.id) });
    blocks.push({ type: "map", title: "On the map", place_ids: places.map((p) => p.id) });
  }
  return {
    tile_id: tileId, draft: true, content_version: GUIDE_VERSION,
    area: getArea(tileId),
    summary: top.length ? `Near ${listNames(top)}.` : "A quiet block.",
    theme: { accent: "#F08A24", highlight: "#FCEFA1" },
    blocks,
    tile_narration: top.length ? `You're near ${listNames(top)}.` : "",
    places,
  };
}

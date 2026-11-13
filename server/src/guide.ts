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
    summary: top.length ? `Near ${listNames(top)}.` : "A quiet block.",
    vibe: "mixed",
    theme: { accent: "#F08A24", highlight: "#FCEFA1" },
    blocks,
    tile_narration: top.length ? `You're near ${listNames(top)}.` : "",
    places,
    suggested_route: places.map((p) => p.id),
  };
}

// ---------------------------------------------------------------- Claude

export const CLAUDE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "vibe", "theme", "blocks", "tile_narration", "places", "suggested_route"],
  properties: {
    summary: { type: "string" },
    vibe: { type: "string", enum: ["historic", "food", "nature", "nightlife", "arts", "civic", "shopping", "residential", "mixed"] },
    theme: {
      type: "object", additionalProperties: false, required: ["accent", "highlight"],
      properties: { accent: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" }, highlight: { type: "string", pattern: "^#[0-9A-Fa-f]{6}$" } },
    },
    blocks: {
      type: "array", minItems: 2, maxItems: 7,
      items: {
        type: "object", additionalProperties: false, required: ["type"],
        properties: {
          type: { type: "string", enum: ["lede", "carousel", "take", "map"] },
          text: { type: "string" },
          highlight: { type: "array", items: { type: "string" } },
          title: { type: "string" },
          size: { type: "string", enum: ["large", "small"] },
          place_ids: { type: "array", items: { type: "string" } },
        },
      },
    },
    tile_narration: { type: "string" },
    places: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["id", "name", "lat", "lng", "category", "icon", "tags", "one_liner", "description", "narration", "sources", "importance"],
        properties: {
          id: { type: "string" },
          name: { type: "string" },
          lat: { type: "number" }, lng: { type: "number" },
          category: { type: "string" },
          icon: { type: "string", enum: ["castle", "tower", "anchor", "museum", "church", "park", "food", "coffee", "bar", "art", "shop", "monument", "statue", "square", "library", "theatre", "pin"] },
          tags: { type: "array", items: { type: "string" }, maxItems: 2 },
          one_liner: { type: "string", maxLength: 100 },
          description: { type: "string" },
          why_stop: { type: "string" },
          fun_fact: { type: "string" },
          best_time: { type: "string" },
          time_needed_min: { type: "integer" },
          narration: { type: "string" },
          sources: { type: "array", items: { type: "string" } },
          importance: { type: "integer", minimum: 1, maximum: 5 },
        },
      },
    },
    suggested_route: { type: "array", items: { type: "string" } },
  },
} as const;

/** Constrain each model batch to the exact input count and allowed identities. */
export function schemaForPlaces(places: OsmPlace[]) {
  return {
    ...CLAUDE_SCHEMA,
    properties: { ...CLAUDE_SCHEMA.properties, places: {
      ...CLAUDE_SCHEMA.properties.places, minItems: places.length, maxItems: places.length,
      items: { ...CLAUDE_SCHEMA.properties.places.items, properties: {
        ...CLAUDE_SCHEMA.properties.places.items.properties,
        id: { type: "string", enum: places.map((p) => p.id) },
      } },
    } },
  };
}

export function buildPrompt(tileId: string, osm: OsmPlace[], enr: Map<string, Enriched>, localTime: string) {
  const b = tileBounds(tileId);
  const candidates = osm.map((p) => {
    const e = enr.get(p.id);
    return {
      id: p.id, name: p.name, lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6), kind: p.kind,
      place_tags: Object.fromEntries(Object.entries(p.tags).filter(([k]) => /^(apple_maps_url|apple_category|cuisine|opening_hours|start_date|architect|heritage|website|description|denomination|artist_name|building|shop|amenity|brand|operator|office|craft|addr:.*|contact:.*|diet:.*|menu.*|outdoor_seating|takeaway|reservation|wheelchair)$/.test(k))),
      wikidata_description: e?.description,
      height_m: heightOf(p.tags, e),
      wikipedia_extract: e?.extract?.slice(0, 900),
      has_photo: !!e?.image,
    };
  });
  return `You are writing a walking-tour guide for one 200 m × 200 m city block, for someone standing in it right now.
Tile bounds: ${b.south.toFixed(6)},${b.west.toFixed(6)} (SW) to ${b.north.toFixed(6)},${b.east.toFixed(6)} (NE). Local time: ${localTime}.
Here are the discovered places inside the tile, with Wikipedia extracts where available (JSON).
IDs beginning "apple:" are Apple Maps listings; IDs beginning "osm:" are OpenStreetMap listings. Treat each source as mapped information, not proof of live opening hours:
${JSON.stringify(candidates)}

1. Return EVERY one of the ${osm.length} supplied places, exactly once, with its exact supplied id. These are the most notable
   places in the block (the app also shows minor shops and offices from the map without your help). Do not combine nearby
   businesses or branches and do not add unsupplied places.
2. Write specific, sourced facts about EACH individual venue, not a generic lecture about its cuisine or neighbourhood.
   For food venues include cuisine, what is actually served, specialties, practical details and history ONLY where supported.
   Use supplied facts first, then WebFetch on official websites or menus and web search when needed for missing venue details.
   Research every sparse venue; there is no tile-wide four-search allowance. Put actual supporting URLs in sources.
   Never invent menu items, prices, awards, hours, visual details or recommendations. Say when venue-specific information is
   limited. OSM hours are mapped hours, not proof a business is open now; never claim live availability from local time alone.
3. Compose the screen as a list of blocks. Open with a "lede": one sentence that names the 2–3 best places, with those
   names in "highlight". Group the rest into "carousel" blocks with short, specific titles (e.g. "Royal Copenhagen",
   "Coffee nearby"), not generic ones; use size "large" for the main sights and "small" for secondary ones. Add a "take"
   block titled "My honest take": a plain opinion on what to do here and what to skip. End with a "map" block listing
   ALL supplied place ids. Every supplied place must also appear in a carousel. Pick the order and grouping that suit this block.
4. "tile_narration": 20–30 seconds spoken aloud when the walker enters the block. Each place's "narration": normally 25–45 seconds;
   use a shorter factual account when evidence is sparse rather than padding it with generic or invented details. It is
   spoken aloud, conversational, no lists, no URLs, no parentheses. The app speaks "To your left is <name>." (or ahead/right/
   behind, worked out live from the walker's position) immediately before it, so do NOT start with the name, a direction, or
   where to look ("Right beside you", "On your left", "Look at", "Head to"), and never use left/right/ahead/behind anywhere.
   Start with what makes it interesting; visual details to spot ("the gilded spire", "the red-brick facade") are welcome.
   When "height_m" is given the app already says "Look up: it rises about N metres." for tall places, so don't repeat the
   number in the narration; use it in "description" instead (e.g. how many storeys, or how it compares with the rooftops).
5. "theme": an accent colour for pins and a soft highlight colour for the lede that suit the block (e.g. warm orange and
   pale yellow for a historic centre, green for a park). Keep the highlight light enough for dark text.
Return only JSON that matches the schema.`;
}

/** Merge Claude's output with our trusted data: images, real coordinates, valid ids. */
export function finalizeGuide(tileId: string, raw: any, osm: OsmPlace[], enr: Map<string, Enriched>, ms: number): TileGuide {
  const byId = new Map(osm.map((p) => [p.id, p]));
  const tiers = tiersFor(osm);
  const places: GuidePlace[] = [];
  const seen = new Set<string>();
  for (const p of raw.places ?? []) {
    const known = byId.get(p.id);
    if (!known || seen.has(p.id)) throw new Error(`Unexpected or duplicate place: ${p.id}`);
    seen.add(p.id);
    const e = enr.get(known.id);
    const { unresearched, ...rest } = p;
    places.push({
      ...rest,
      ...(unresearched ? { unresearched: true } : {}),
      notability: known.score, tier: tiers.get(known.id), height_m: heightOf(known.tags, e),
      name: known.name,
      lat: known.lat,
      lng: known.lng,
      images: e?.image ? [e.image] : [],
      sources: [...new Set([...(p.sources ?? []), e?.wiki_url,
        known.tags.apple_maps_url, known.id.startsWith("osm:") ? `https://www.openstreetmap.org/${known.id.slice(4)}` : undefined].filter(Boolean))],
    });
  }
  const missing = osm.filter((p) => !seen.has(p.id));
  if (missing.length) throw new Error(`Incomplete guide: missing ${missing.length} places`);
  const ids = new Set(places.map((p) => p.id));
  const blocks: Block[] = (raw.blocks ?? [])
    .map((bl: any): Block | null => {
      if (bl.type === "lede" && bl.text) return { type: "lede", text: bl.text, highlight: bl.highlight ?? [] };
      if (bl.type === "take" && bl.text) return { type: "take", title: bl.title || "My honest take", text: bl.text };
      const pids = (bl.place_ids ?? []).filter((id: string) => ids.has(id));
      if (bl.type === "carousel" && pids.length) return { type: "carousel", title: bl.title || "Nearby", size: bl.size === "small" ? "small" : "large", place_ids: pids };
      if (bl.type === "map" && pids.length) return { type: "map", title: bl.title || "See them on a map", place_ids: pids };
      return null;
    })
    .filter(Boolean) as Block[];
  const listed = new Set(blocks.flatMap((bl) => bl.type === "carousel" ? bl.place_ids : []));
  const unlisted = places.filter((p) => !listed.has(p.id));
  if (unlisted.length) blocks.push({ type: "carousel", title: "More nearby", size: "small", place_ids: unlisted.map((p) => p.id) });
  // The map is always exhaustive, even if the model's editorial blocks omit a reference.
  const withoutMaps: Block[] = blocks.filter((bl) => bl.type !== "map");
  withoutMaps.push({ type: "map", title: "All nearby places", place_ids: [...ids] });
  return {
    tile_id: tileId, draft: false, content_version: GUIDE_VERSION,
    summary: raw.summary ?? "",
    vibe: raw.vibe ?? "mixed",
    theme: raw.theme ?? { accent: "#F08A24", highlight: "#FCEFA1" },
    blocks: withoutMaps,
    tile_narration: raw.tile_narration ?? "",
    places,
    suggested_route: (raw.suggested_route ?? []).filter((id: string) => ids.has(id)),
    generated_ms: ms,
  };
}

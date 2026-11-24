// Wire + data types shared by server and app.
import type { ProviderId } from "./providers";
export const GUIDE_VERSION = 9; // 3: notability tiers + [[icon]] reading markers; 4: block stories replace per-place narration and the "take"; 5: streamed stories, new story spec, [[id:words]] markers; 6: one researched narrative per block, no place research; 7: told as a story in threads, not ranked; 8: as long as the block deserves, may hand off to a nearby place; 9: street areas, fast opening, deeper narratives

export type Icon =
  | "castle" | "tower" | "anchor" | "museum" | "church" | "park" | "food" | "coffee"
  | "bar" | "art" | "shop" | "monument" | "statue" | "square" | "library" | "theatre" | "pin";

export type GuideImage = { url: string; credit?: string };

export type GuidePlace = {
  id: string; // "osm:node/123" or "extra:<slug>"
  name: string;
  lat: number;
  lng: number;
  category: string;
  icon: Icon;
  tags: string[]; // ≤ 2, shown under the card
  one_liner: string;
  description: string;
  narration?: string; // the first sentences of the place's Wikipedia article: spoken when a block has no story yet
  images: GuideImage[];
  sources: string[];
  importance: number; // 5 = must see … 1 = minor
  notability?: number; // 0–100 server score used to rank places within a block
  tier?: "notable" | "lazy" | "minor"; // by notability: the top 20, the next 50 (both go into the block narrative), the rest
  unresearched?: boolean; // the card holds the map/Wikipedia text (always, since cards are no longer researched)
  /** OpenStreetMap building outline the server matched to this place (pin inside it, or a same-named one beside it). Walls, not visibility. */
  footprint?: { lat: number; lng: number }[];
  height_m?: number; // building/structure height from Wikidata (P2048) or OpenStreetMap height / building:levels
};

export type Block =
  | { type: "lede"; text: string; highlight: string[] }
  | { type: "carousel"; title: string; size: "large" | "small"; place_ids: string[] }
  | { type: "map"; title: string; place_ids: string[] };

export type TileGuide = {
  area?: import("./areas").TourArea;
  /** Building outlines around the block (OpenStreetMap), each ring flattened [lat, lng, lat, lng, …]: only to tell
   * whether walls stand between you and a place, never what you can see. Attached when sent to the phone. */
  walls?: number[][];
  place_source?: ProviderId; // which places adapter discovered this block (missing = "osm", from before adapters)
  content_version?: number;
  discovery_complete?: boolean; // false when cached/landmark fallback could not refresh full map coverage
  tile_id: string;
  draft: boolean; // true = places only, narrative not written yet; false = narrative written and stored
  summary: string;
  theme: { accent: string; highlight: string };
  blocks: Block[];
  tile_narration: string;
  story?: StoryPart[]; // the block's narrative, in the order it is told: researched and written before you arrive
  handoff?: Handoff; // the narrative ends "There will be more action at <name>.": the app adds walking directions to it
  streaming?: boolean; // phone only: parts of the narrative are still arriving
  places: GuidePlace[];
  generated_ms?: number;
};

/** One stretch of a block story. With a place_id the app says where that place is (relative to you) right before it. */
export type StoryPart = { place_id?: string; text: string };

/** A notable place up to three blocks away that the narrative points the walker to. */
export type Handoff = { name: string; lat: number; lng: number; tile_id: string };
export const HANDOFF_PREFIX = "There will be more action at ";

/** One leg of a walking route: where it ends and how long it is (from Apple Maps on the server). */
export type RouteStep = { lat: number; lng: number; distance_m: number; toward_lat: number; toward_lng: number }; // toward: ~25 m in, for the step's starting direction

export type ClientMsg =
  | { t: "hello"; device_id: string; app_version?: string; tile_id?: string; map_source?: ProviderId; tile_plan?: boolean }
  | { t: "fix"; lat: number; lng: number; acc?: number | null; heading?: number | null; speed?: number | null; ts: number }
  | { t: "tile_plan"; tile_ids: string[]; /** guideHash of the guides the phone already holds, so they aren't sent again */ have?: Record<string, string> }
  | { t: "tile_request"; tile_id: string; priority: "high" | "normal" }
  | { t: "route_request"; id: string; from: { lat: number; lng: number }; to: { lat: number; lng: number } };

export type TileState = "cached" | "queued" | "running" | "failed";

export type ServerMsg =
  | { t: "areas"; areas: import("./areas").TourArea[] }
  | { t: "welcome"; device_id: string; server_time: number; research_time_s?: number; tile_plan?: boolean }
  | { t: "error"; message: string }
  | { t: "tile_status"; tile_id: string; state: TileState; eta_s?: number; detail?: string }
  | { t: "tile_ready"; tile_id: string; guide: TileGuide }
  | { t: "story_part"; tile_id: string; index: number; part: StoryPart } // the narrative, streamed as written
  | { t: "route"; id: string; steps: RouteStep[] | null }; // walking route for a route_request (null: none found)

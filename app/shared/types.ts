// Wire + data types shared by server and app.
import type { ProviderId } from "./providers";
export const GUIDE_VERSION = 2;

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
  why_stop?: string | null;
  fun_fact?: string | null;
  best_time?: string | null;
  time_needed_min?: number | null;
  narration: string;
  images: GuideImage[];
  sources: string[];
  importance: number; // 5 = must see … 1 = minor
  notability?: number; // 0–100 server score used to rank places within a block
  tier?: "notable" | "lazy" | "minor"; // top 20 researched now, next 50 on demand, the rest keep their map facts
  unresearched?: boolean; // still the quick map/Wikipedia text, not written by Claude
  height_m?: number; // building/structure height from Wikidata (P2048) or OpenStreetMap height / building:levels
};

export type Block =
  | { type: "lede"; text: string; highlight: string[] }
  | { type: "carousel"; title: string; size: "large" | "small"; place_ids: string[] }
  | { type: "take"; title: string; text: string }
  | { type: "map"; title: string; place_ids: string[] };

export type TileGuide = {
  place_source?: ProviderId; // which places adapter discovered this block (missing = "osm", from before adapters)
  content_version?: number;
  discovery_complete?: boolean; // false when cached/landmark fallback could not refresh full map coverage
  tile_id: string;
  draft: boolean; // true = instant OSM/Wikipedia version, false = Claude version
  summary: string;
  vibe: string;
  theme: { accent: string; highlight: string };
  blocks: Block[];
  tile_narration: string;
  places: GuidePlace[];
  suggested_route: string[];
  generated_ms?: number;
};

export type ClientMsg =
  | { t: "hello"; device_id: string; token: string; app_version?: string; tile_id?: string; map_source?: ProviderId }
  | { t: "fix"; lat: number; lng: number; acc?: number | null; heading?: number | null; speed?: number | null; ts: number }
  | { t: "tile_request"; tile_id: string; priority: "high" | "normal" }
  | { t: "place_request"; tile_id: string; place_ids: string[] }; // research these "lazy" places now (tapped or walked up to)

export type TileState = "cached" | "queued" | "running" | "failed";

export type ServerMsg =
  | { t: "welcome"; device_id: string; server_time: number }
  | { t: "error"; message: string }
  | { t: "tile_status"; tile_id: string; state: TileState; eta_s?: number; detail?: string }
  | { t: "tile_ready"; tile_id: string; guide: TileGuide };

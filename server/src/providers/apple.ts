import { tileBounds } from "../../../shared/geo";
import { applePlacesForTile, borrowOsmLinks, promoteApple } from "../apple-places";
import { rawInBounds } from "../db";
import { ensureArea } from "../places";
import type { PlaceProvider } from "./types";

// Apple Maps via MapKit on this Mac (scripts/apple-places.swift). MapKit gives names, categories, addresses and
// Look Around imagery, but no Wikipedia links, descriptions, photos or building heights — those come from the shared
// enrichment step, matched through cached OpenStreetMap data.
export const apple: PlaceProvider = {
  id: "apple",
  discover: (gridId, high) => applePlacesForTile(gridId, high),
  promote: promoteApple,
  supplement(gridId, places) {
    borrowOsmLinks(places, rawInBounds(tileBounds(gridId), 0.0015));
    void ensureArea(gridId).catch(() => {}); // fills the OSM cache used for links next time
  },
};

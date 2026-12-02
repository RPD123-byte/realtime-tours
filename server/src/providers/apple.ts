import { tileBounds } from "@shared/geo";
import { ensureArea } from "../geo/places";
import type { TourStore } from "../storage/db";
import { applePlacesForTile, borrowOsmLinks, promoteApple } from "./apple-places";
import type { PlaceProvider } from "./types";

// Apple Maps via native MapKit helper (`server/native/`). MapKit gives names, categories, addresses and
// Look Around imagery, while Wikipedia links, descriptions, photos and heights come from shared enrichment.
export function createAppleProvider(store: TourStore): PlaceProvider {
  return {
    id: "apple",
    discover: (gridId, high) => applePlacesForTile(gridId, high),
    promote: promoteApple,
    supplement(gridId, places) {
      borrowOsmLinks(places, store.rawInBounds(tileBounds(gridId), 0.0015));
      void ensureArea(gridId, { store }).catch(() => {});
    },
  };
}

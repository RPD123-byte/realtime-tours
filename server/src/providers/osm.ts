import { placesForTile } from "../geo/places";
import type { TourStore } from "../storage/db";
import type { PlaceProvider } from "./types";

export function createOsmProvider(store: TourStore): PlaceProvider {
  return {
    id: "osm",
    discover: (gridId) => placesForTile(gridId, { store }),
  };
}

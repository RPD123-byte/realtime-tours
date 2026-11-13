import { placesForTile } from "../places";
import type { PlaceProvider } from "./types";

export const osm: PlaceProvider = {
  id: "osm",
  discover: (gridId) => placesForTile(gridId),
};

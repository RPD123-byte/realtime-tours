import { DEFAULT_PROVIDER, isProvider, type ProviderId } from "../../../shared/providers";
import { apple } from "./apple";
import { osm } from "./osm";
import type { PlaceProvider } from "./types";

const registry: Record<ProviderId, PlaceProvider> = { apple, osm };

/** Server-wide default; a phone can still ask for a specific provider in its hello. */
export const SERVER_DEFAULT: ProviderId = isProvider(process.env.PLACE_PROVIDER) ? process.env.PLACE_PROVIDER : DEFAULT_PROVIDER;

export const providerFor = (requested?: unknown): ProviderId => (isProvider(requested) ? requested : SERVER_DEFAULT);
export const provider = (id: ProviderId): PlaceProvider => registry[id];

// Cache keys: "<provider>/<grid>" so each provider's guides are stored apart. OSM keeps its original bare keys.
export const tileKey = (id: ProviderId, gridId: string) => (id === "osm" ? gridId : `${id}/${gridId}`);
export function parseTileKey(key: string): { provider: ProviderId; gridId: string } {
  const slash = key.indexOf("/");
  const p = slash > 0 ? key.slice(0, slash) : "osm";
  return isProvider(p) ? { provider: p, gridId: key.slice(slash + 1) } : { provider: "osm", gridId: key };
}

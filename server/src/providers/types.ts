import type { ProviderId } from "../../../shared/providers";
import type { OsmPlace } from "../osm";

export type Discovery = { places: OsmPlace[]; areaCached: boolean; complete: boolean };

/** One source of places for a 200 m block. Everything after discovery (Wikipedia/Wikidata facts, ranking, Claude) is shared. */
export interface PlaceProvider {
  id: ProviderId;
  /** All named places in the block. `high` = someone is standing in it, so jump the provider's own queue. */
  discover(gridId: string, high: boolean): Promise<Discovery>;
  /** A queued, prefetched block became the one someone is standing in. */
  promote?(gridId: string): void;
  /** Fill gaps the provider can't supply (e.g. Apple has no Wikipedia links, so borrow them from cached OSM). */
  supplement?(gridId: string, places: OsmPlace[]): void;
}

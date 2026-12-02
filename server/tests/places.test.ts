import { expect, mock, test } from "bun:test";
import { tileBounds } from "../../app/shared/geo";
import { placesForTile } from "../src/geo/places";

const b = tileBounds("3948:30989");
const lat = (b.south + b.north) / 2;
const lng = (b.west + b.east) / 2;

test("existing local places are usable even when their area refresh fails", async () => {
  const raw = [{ id: "osm:node/1", lat, lng, tags: { name: "Cached landmark", tourism: "museum" } }];
  const save = mock(() => {});
  const result = await placesForTile("3948:30989", {
    store: { areaFetched: () => false, rawInBounds: () => raw, saveArea: save },
    fetchOsmArea: async () => {
      throw new Error("Overpass down");
    },
    fetchFn: (async () => Response.json({ query: { geosearch: [] } })) as typeof fetch,
    wikipediaDelayMs: 20,
  });
  expect(result.complete).toBe(false);
  expect(result.places[0].name).toBe("Cached landmark");
});

test("a cold tile uses geolocated Wikipedia landmarks when Overpass fails", async () => {
  const save = mock(() => {});
  const result = await placesForTile("3948:30989", {
    store: { areaFetched: () => false, rawInBounds: () => [], saveArea: save },
    fetchOsmArea: async () => {
      throw new Error("Overpass down");
    },
    fetchFn: (async () =>
      Response.json({ query: { geosearch: [{ pageid: 2, title: "Wikipedia landmark", lat, lon: lng }] } })) as typeof fetch,
    wikipediaDelayMs: 20,
  });
  expect(result.places[0].id).toBe("wiki:en:2");
  expect(save.mock.calls.at(-1)?.[2]).toBe(false);
});

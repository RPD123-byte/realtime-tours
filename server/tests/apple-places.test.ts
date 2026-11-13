import { expect, test } from "bun:test";
import { appleToPlace } from "../src/apple-places";
import { buildDraft, buildPrompt, finalizeGuide } from "../src/guide";
const apple = { id: "apple:test", name: "Local restaurant", lat: 55.682, lng: 12.574, category: "Restaurant", website: "https://example.com/menu", phone: "+45 12345678", address: "Example Street 1", mapURL: "https://maps.apple.com/?q=Local+restaurant" };
test("Apple identity, coordinates and restaurant details survive guide creation", () => {
  const p = appleToPlace(apple);
  expect(p.id).toBe(apple.id);
  expect(p.icon).toBe("food");
  expect(p.tags["addr:full"]).toBe(apple.address);
  const draft = buildDraft("3945:30992", [p], new Map());
  expect(draft.places[0].sources).toContain(apple.mapURL);
  expect(buildPrompt("3945:30992", [p], new Map(), "Friday")).toContain(apple.website);
  const raw = { ...draft, places: draft.places.map((p) => ({ ...p, lat: 0 })) };
  const guide = finalizeGuide("3945:30992", raw, [p], new Map(), 1);
  expect(guide.places[0].lat).toBe(apple.lat);
  expect(guide.places[0].sources).toContain(apple.mapURL);
});
test("Apple categories preserve useful icons rather than treating every POI as a shop", () => {
  expect(appleToPlace({ ...apple, category: "Cafe" }).icon).toBe("coffee");
  expect(appleToPlace({ ...apple, category: "Museum" }).icon).toBe("museum");
  expect(appleToPlace({ ...apple, category: "Park" }).icon).toBe("park");
  expect(appleToPlace({ ...apple, category: "Place" }).icon).toBe("pin");
});

test("Apple landmarks borrow Wikidata links from a same-named OSM feature nearby, never from far away", async () => {
  const { borrowOsmLinks, appleToPlace } = await import("../src/apple-places");
  const castle = appleToPlace({ id: "apple:I1", name: "Rosenborg Castle", lat: 55.6857, lng: 12.5773, category: "Castle", mapURL: "https://maps.apple.com/" });
  const garden = appleToPlace({ id: "apple:I2", name: "The King's Garden", lat: 55.6852, lng: 12.5800, category: "Park", mapURL: "https://maps.apple.com/" });
  const shop = appleToPlace({ id: "apple:I3", name: "Kongens Have", lat: 55.70, lng: 12.60, category: "Store", mapURL: "https://maps.apple.com/" });
  borrowOsmLinks([castle, garden, shop], [
    { lat: 55.6859, lng: 12.5776, tags: { name: "Rosenborg Slot", "name:en": "Rosenborg Castle", wikidata: "Q206101" } },
    { lat: 55.6855, lng: 12.5797, tags: { name: "Kongens Have", "name:en": "King's Garden", wikidata: "Q1898947" } },
  ]);
  expect(castle.tags.wikidata).toBe("Q206101");
  expect(garden.tags.wikidata).toBe("Q1898947");
  expect(shop.tags.wikidata).toBeUndefined();
});

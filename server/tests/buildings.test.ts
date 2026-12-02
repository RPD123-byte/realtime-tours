import { expect, test } from "bun:test";
import { mapBuildings, matchFootprint, registerBuildings, withFootprints } from "../src/geo/buildings";

// A tiny OSM map.json: a large named hall, a small shop building inside the same street front, and a same-named
// building next to its pin. Coordinates are synthetic (no real place) so the rules are tested, not one city.
const base = { lat: 50, lng: 10 };
const m = (dx: number, dy: number) => ({ lat: base.lat + dy / 111_320, lon: base.lng + dx / (111_320 * Math.cos(base.lat * Math.PI / 180)) });
let id = 1;
const nodes: any[] = [];
const ring = (pts: [number, number][]) => {
  const ids = pts.map(([x, y]) => { const n = { type: "node", id: id++, ...m(x, y) }; nodes.push(n); return n.id; });
  return [...ids, ids[0]];
};
const elements = () => [
  ...nodes,
  { type: "way", id: 100, tags: { building: "yes", name: "Grand Hall" }, nodes: hall },
  { type: "way", id: 101, tags: { building: "retail" }, nodes: shop },
  { type: "way", id: 102, tags: { building: "yes", name: "Tower Café" }, nodes: cafe },
  { type: "way", id: 103, tags: { building: "no" }, nodes: notBuilding },
  { type: "way", id: 104, tags: { highway: "residential" }, nodes: [hall[0], hall[1]] },
  { type: "relation", id: 200, tags: { type: "multipolygon", building: "yes", name: "Courtyard Block" }, members: [{ type: "way", ref: 105, role: "outer" }] },
  { type: "way", id: 105, nodes: courtyard },
];
const hall = ring([[0, 0], [120, 0], [120, 60], [0, 60]]);
const shop = ring([[10, 10], [20, 10], [20, 20], [10, 20]]); // inside the hall's outline (a mapping overlap)
const cafe = ring([[200, 0], [215, 0], [215, 15], [200, 15]]);
const notBuilding = ring([[300, 0], [310, 0], [310, 10], [300, 10]]);
const courtyard = ring([[400, 0], [460, 0], [460, 40], [400, 40]]);

test("buildings come from closed building ways and multipolygon outers, never building=no or streets", () => {
  const b = mapBuildings(elements());
  expect(b.map((x) => x.name ?? "(shop)").sort()).toEqual(["(shop)", "Courtyard Block", "Grand Hall", "Tower Café"]);
  expect(b.find((x) => x.name === "Grand Hall")!.areaM2).toBeCloseTo(7200, -1);
});

test("a pin inside outlines picks the same-named one, else the smallest; a same-named one beside the pin counts; else none", () => {
  const b = mapBuildings(elements());
  const at = (dx: number, dy: number, name: string) => { const p = m(dx, dy); return { name, lat: p.lat, lng: p.lon }; };
  expect(matchFootprint(at(15, 15, "Grand Hall"), b)!.name).toBe("Grand Hall");
  expect(matchFootprint(at(15, 15, "Shoe Shop"), b)!.name).toBeUndefined(); // the small shop outline
  expect(matchFootprint(at(60, 40, "Box Office"), b)!.name).toBe("Grand Hall");
  expect(matchFootprint(at(225, 5, "Tower Cafe"), b)!.name).toBe("Tower Café"); // 10 m off, accents ignored
  expect(matchFootprint(at(260, 5, "Tower Café"), b)).toBeUndefined(); // 45 m off: too far to trust
  expect(matchFootprint(at(225, 5, "Bakery"), b)).toBeUndefined(); // near but a different name
});

test("guides sent to the phone get matched outlines; unmatched places keep only their pin", () => {
  registerBuildings("test", mapBuildings(elements()));
  const p = (dx: number, dy: number, name: string) => { const q = m(dx, dy); return { id: name, name, lat: q.lat, lng: q.lon } as any; };
  const guide = { tile_id: "t", places: [p(60, 40, "Grand Hall"), p(1000, 1000, "Nowhere")] } as any;
  const out = withFootprints(guide);
  expect(out.places[0].footprint?.length).toBe(4);
  expect(out.places[1].footprint).toBeUndefined();
  expect(guide.places[0].footprint).toBeUndefined(); // the stored guide is not changed
});

test("guides also carry the building outlines around the block, small, so the phone can tell when walls stand in between", () => {
  registerBuildings("test", mapBuildings(elements()));
  const q = m(60, 40);
  const out = withFootprints({ tile_id: "t", places: [{ id: "h", name: "Grand Hall", lat: q.lat, lng: q.lon }] } as any);
  const walls = out.walls!;
  expect(walls.length).toBe(2); // the hall and the shop inside it; the café (140 m) and courtyard block are too far to matter
  expect(walls.every((w) => w.length % 2 === 0 && w.length <= 48)).toBe(true); // flattened lat,lng; at most 24 points
  const far = withFootprints({ tile_id: "f", places: [{ id: "x", name: "Nowhere", lat: base.lat + 1, lng: base.lng }] } as any);
  expect(far.walls).toBeUndefined(); // nothing near: nothing sent
});

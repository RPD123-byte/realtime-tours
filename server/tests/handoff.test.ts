import { expect, test } from "bun:test";
import { parseHandoff, type Nearby } from "../src/geo/nearby";
import { writeNarrative, narrativePrompt } from "../src/pipeline/story";
import type { OsmPlace } from "../src/geo/osm";

const from = { lat: 55.6813, lng: 12.5759 };
const nearby: Nearby[] = [
  { name: "Kultorvet", about: "square", blocks_away: 2, lat: 55.6829, lng: 12.5733, tile_id: "3945:30992" },
  { name: "The Round Tower", about: "17th-century tower", blocks_away: 1, lat: 55.6813, lng: 12.5757, tile_id: "3946:30992" },
];

test("the handoff sentence is kept and resolved only for a place on the nearby list", () => {
  expect(parseHandoff("A quiet block. There will be more action at Kultorvet.", nearby, from))
    .toEqual({ text: "A quiet block. There will be more action at Kultorvet.", handoff: { name: "Kultorvet", lat: 55.6829, lng: 12.5733, tile_id: "3945:30992" } });
  expect(parseHandoff("Quiet. There will be more action at the Round Tower.", nearby, from).handoff?.name).toBe("The Round Tower");
  expect(parseHandoff("Quiet. There will be more action at Tivoli.", nearby, from)).toEqual({ text: "Quiet." }); // not on the list: dropped
  expect(parseHandoff("Plenty here.", nearby, from)).toEqual({ text: "Plenty here." });
});

test("the writer sees the nearby list (names only, no directions) and the stored narrative carries the handoff", async () => {
  const place = { id: "osm:node/1", name: "Café", kind: "amenity=cafe", icon: "coffee", score: 1, lat: 55.68, lng: 12.57, tags: {} } as unknown as OsmPlace;
  const prompt = narrativePrompt("3945:30991", [place], new Map(), [], nearby);
  expect(prompt).toContain('"name":"Kultorvet"');
  expect(prompt).not.toContain("55.6829"); // no coordinates: the model never works out where things are
  expect(prompt).toContain('"There will be more action at <name>."');
  const streamed: string[] = [];
  const res = await writeNarrative("3945:30991", [place], new Map(), (p) => streamed.push(p.text), {
    opening: false,
    search: (async () => ({ output: { findings: [] }, ms: 1 })) as any,
    stream: (async (_p: string, o: any) => { o.onText("@@ block\nA quiet block of offices.\n@@ block\nNothing to see. There will be more action at Kultorvet."); return { text: "", ms: 1 }; }) as any,
    nearby,
  });
  expect(res.handoff?.name).toBe("Kultorvet");
  expect(streamed).toEqual(["A quiet block of offices.", "Nothing to see. There will be more action at Kultorvet."]);
});

test("a rich block is told at length and never hands off, even if the model writes the sentence", async () => {
  const tower = { id: "osm:node/9", name: "Round Tower", kind: "man_made=tower", icon: "tower", score: 60, lat: 55.68, lng: 12.57, tags: {} } as unknown as OsmPlace;
  const prompt = narrativePrompt("3946:30992", [tower], new Map(), [], nearby);
  expect(prompt).toContain("This block has real stories");
  expect(prompt).not.toContain("There will be more action at <name>");
  const res = await writeNarrative("3946:30992", [tower], new Map(), () => {}, {
    opening: false,
    search: (async () => ({ output: { findings: [] }, ms: 1 })) as any,
    stream: (async (_p: string, o: any) => { o.onText("@@ block\nA ramp for horses. There will be more action at Kultorvet."); return { text: "", ms: 1 }; }) as any,
    nearby,
  });
  expect(res.handoff).toBeUndefined();
  expect(res.parts).toEqual([{ text: "A ramp for horses." }]);
});

import { expect, test } from "bun:test";
import { tileBounds } from "../../app/shared/geo";
import { buildDraft } from "../src/guide";
import { NARRATIVE_PLACES, narrativePrompt, researchPrompt, writeNarrative } from "../src/story";
import { placesInTile, query, type OsmPlace } from "../src/osm";

const tile = "3946:30991";
const b = tileBounds(tile);
const input: OsmPlace[] = Array.from({ length: 61 }, (_, i) => ({
  id: `osm:node/${i}`, name: `Venue ${i}`, lat: (b.south + b.north) / 2, lng: (b.west + b.east) / 2,
  tags: { name: `Venue ${i}`, amenity: "restaurant", cuisine: "indian" }, kind: "amenity=restaurant", icon: "food", score: i % 2 ? -3 : 1,
}));
test("quick guides keep all 61 places; the narrative gets the top 70, facts only", () => {
  expect(buildDraft(tile, input, new Map()).places).toHaveLength(61);
  const many = Array.from({ length: 90 }, (_, i) => ({ ...input[0], id: `osm:node/${i}`, name: `Venue ${i}`,
    tags: { ...input[0].tags, phone: "+45 99887766", website: `https://venue${i}.example` } }));
  const writing = narrativePrompt(tile, many.slice(0, NARRATIVE_PLACES), new Map(), []);
  expect(writing).toContain('"id":"osm:node/69"');
  expect(writing).not.toContain('"id":"osm:node/70"');
  expect(writing).not.toContain("99887766"); // never contact details
  expect(writing).not.toContain("venue0.example"); // the writer gets facts, not links
  expect(researchPrompt(tile, many.slice(0, 2), new Map())).toContain("https://venue0.example"); // research starts from the place's own site
});

test("discovery includes ordinary shops and offices and retains distinct same-name businesses", () => {
  expect(query(b)).toContain('nwr["name"]["shop"]');
  expect(query(b)).toContain('nwr["name"]["office"]');
  expect(query(b)).toContain("out center tags;");
  const raw = input.slice(0, 2).map((p) => ({ ...p, tags: { name: "Same chain" } }));
  expect(placesInTile([...raw, raw[0]], b)).toHaveLength(2);
});

test("story text streamed in odd-sized chunks becomes parts the moment each one is complete", () => {
  const { partStream } = require("../src/storyspec");
  const seen: string[] = [];
  const parser = partStream(new Set(["osm:node/1"]), (part: any, i: number) => seen.push(`${i}:${part.place_id ?? "block"}:${part.text}`));
  const text = "@@ block\nThe tower has a ramp,\nnot stairs.\n@@ osm:node/1\nA king rode up it.\n@@ osm:node/999\nStray id.";
  for (let i = 0; i < text.length; i += 7) {
    parser.push(text.slice(i, i + 7));
    if (text.slice(0, i + 7).includes("@@ osm:node/1\n")) expect(seen[0]).toBe("0:block:The tower has a ramp, not stairs."); // sent before the rest
  }
  expect(parser.end()).toEqual([{ text: "The tower has a ramp, not stairs." }, { place_id: "osm:node/1", text: "A king rode up it." }, { text: "Stray id." }]);
  expect(seen).toHaveLength(3);
});

test("the narrative is researched first, then written by a tool-free call that is all that streams", async () => {
  const calls: string[] = [];
  let searchArgs: any[] = [], writeOpts: any, writePrompt = "";
  const streamed: string[] = [];
  const many = Array.from({ length: 80 }, (_, i) => ({ ...input[0], id: `osm:node/${i}`, name: `Venue ${i}` }));
  const res = await writeNarrative(tile, many, new Map(), (p) => streamed.push(p.text), {
    search: (async (...args: any[]) => {
      calls.push("search"); searchArgs = args;
      return { output: { findings: [{ place_id: "osm:node/1", finding: "Hoof marks on the ramp from a 1716 ride.", source: "https://example.org" }] }, ms: 1, webSearches: 3, costUsd: 0.2 };
    }) as any,
    stream: (async (prompt: string, o: any) => {
      calls.push("write"); writePrompt = prompt; writeOpts = o;
      o.onText("@@ osm:node/1\nLook for the hoof marks.\n@@ block\nAvoid the canteen.");
      return { text: "", ms: 1, costUsd: 0.05 };
    }) as any,
    model: "sonnet",
  });
  expect(calls).toEqual(["search", "write"]); // research first; nothing from it is streamed
  expect(searchArgs[0]).toContain('"id":"osm:node/69"'); // the top 70 places go to research
  expect(searchArgs[0]).not.toContain('"id":"osm:node/70"');
  expect(searchArgs[3]).toBe("WebSearch,WebFetch");
  expect(writeOpts.tools).toBe(""); // the writer has no tools, so it can only write the narrative
  expect(writeOpts.model).toBe("sonnet");
  expect(writePrompt).toContain("Hoof marks on the ramp from a 1716 ride.");
  expect(writePrompt).toContain("you have no");
  expect(writePrompt).toContain("Do not think it over first");
  expect(streamed).toEqual(["Look for the hoof marks.", "Avoid the canteen."]);
  expect(res.parts).toEqual([{ place_id: "osm:node/1", text: "Look for the hoof marks." }, { text: "Avoid the canteen." }]);
  expect(res.costUsd).toBeCloseTo(0.25);
  expect(res.webSearches).toBe(3);
});

test("if the research call fails, the narrative is still written from what is known", async () => {
  let writePrompt = "";
  const res = await writeNarrative(tile, input.slice(0, 3), new Map(), () => {}, {
    search: (async () => { throw new Error("rate limited"); }) as any,
    stream: (async (prompt: string, o: any) => { writePrompt = prompt; o.onText("@@ block\nA block of curry houses."); return { text: "", ms: 1 }; }) as any,
  });
  expect(writePrompt).toContain("[]"); // no findings
  expect(res.parts).toEqual([{ text: "A block of curry houses." }]);
});

import { expect, test } from "bun:test";
import { tileBounds } from "../../app/shared/geo";
import { buildDraft, buildPrompt, finalizeGuide, schemaForPlaces } from "../src/guide";
import { generateGuide, PLACES_PER_BATCH } from "../src/generate";
import { LAZY_N, NOTABLE_N } from "../src/notability";
import { placesInTile, query, type OsmPlace } from "../src/osm";

const tile = "3946:30991";
const b = tileBounds(tile);
const input: OsmPlace[] = Array.from({ length: 61 }, (_, i) => ({
  id: `osm:node/${i}`, name: `Venue ${i}`, lat: (b.south + b.north) / 2, lng: (b.west + b.east) / 2,
  tags: { name: `Venue ${i}`, amenity: "restaurant", cuisine: "indian" }, kind: "amenity=restaurant", icon: "food", score: i % 2 ? -3 : 1,
}));
const entry = (p: OsmPlace) => ({ ...p, category: "Restaurant", tags: [], one_liner: "Restaurant", description: `Mapped Indian restaurant: ${p.name}.`,
  narration: `This is ${p.name}, a mapped Indian restaurant.`, sources: [], importance: 1 });
const output = (ps: OsmPlace[]) => ({ summary: "Nearby businesses", vibe: "food", theme: { accent: "#112233", highlight: "#EEEEEE" }, tile_narration: "Nearby businesses.",
  places: ps.map(entry), blocks: [{ type: "lede", text: "Nearby businesses", highlight: [] }], suggested_route: [] });

test("quick guides and model inputs retain all 61 places, including low-ranked chains", () => {
  expect(buildDraft(tile, input, new Map()).places).toHaveLength(61);
  const prompt = buildPrompt(tile, input, new Map(), "Friday");
  for (const p of input) expect(prompt).toContain(`"id":"${p.id}"`);
  expect(schemaForPlaces(input).properties.places.minItems).toBe(61);
  expect(schemaForPlaces(input).properties.places.maxItems).toBe(61);
});

test("dense tiles research only the notable tier and every place stays reachable on the screen and map", async () => {
  const counts: number[] = [];
  const progress: { draft: boolean; count: number; researched: number }[] = [];
  const result = await generateGuide(tile, input, new Map(), "Friday", async (_prompt, _timeout, schema: any) => {
    const ids = schema.properties.places.items.properties.id.enum;
    counts.push(ids.length);
    return { output: output(input.filter((p) => ids.includes(p.id))), ms: 1 };
  }, (guide, researched) => progress.push({ draft: guide.draft, count: guide.places.length, researched }));
  expect(counts).toHaveLength(Math.ceil(NOTABLE_N / PLACES_PER_BATCH));
  expect(result.guide.places.map((p) => p.id)).toEqual(input.map((p) => p.id));
  expect(result.guide.blocks.find((b) => b.type === "map")?.place_ids).toHaveLength(61);
  const visible = new Set(result.guide.blocks.flatMap((b) => b.type === "carousel" ? b.place_ids : []));
  expect(visible.size).toBe(61);
  expect(progress).toHaveLength(counts.length - 1);
  expect(progress.every((p) => p.draft && p.count === 61)).toBe(true);
  expect(progress[0].researched).toBe(PLACES_PER_BATCH);
  expect(result.guide.draft).toBe(false);
  const tiers = result.guide.places.map((p) => p.tier);
  expect(tiers.filter((t) => t === "notable")).toHaveLength(NOTABLE_N);
  expect(tiers.filter((t) => t === "lazy")).toHaveLength(Math.min(LAZY_N, 61 - NOTABLE_N));
  expect(result.guide.places.filter((p) => p.unresearched)).toHaveLength(61 - NOTABLE_N);
  expect(result.guide.places.filter((p) => p.tier === "notable").every((p) => !p.unresearched)).toBe(true);
});

test("missing model entries are retried and never silently certified complete", async () => {
  let calls = 0;
  const result = await generateGuide(tile, input.slice(0, 2), new Map(), "Friday", async (_prompt, _timeout, schema: any) => {
    const ids = schema.properties.places.items.properties.id.enum;
    const ps = input.filter((p) => ids.includes(p.id));
    calls++;
    return { output: output(calls === 1 ? ps.slice(0, 1) : ps), ms: 1 };
  });
  expect(calls).toBe(2);
  expect(result.guide.places).toHaveLength(2);
  await expect(generateGuide(tile, input.slice(0, 2), new Map(), "Friday", async () => ({ output: output([]), ms: 1 }))).rejects.toThrow("omitted 2 required places");
});

test("validation rejects missing, duplicate and unknown records and preserves trusted coordinates", () => {
  expect(() => finalizeGuide(tile, output(input.slice(0, 1)), input.slice(0, 2), new Map(), 1)).toThrow("Incomplete guide");
  expect(() => finalizeGuide(tile, output([input[0], input[0]]), input.slice(0, 2), new Map(), 1)).toThrow("duplicate");
  expect(() => finalizeGuide(tile, output([{ ...input[0], id: "extra:invented" }]), input.slice(0, 1), new Map(), 1)).toThrow("Unexpected");
  const raw = output(input.slice(0, 1)); raw.places[0].lat = 0;
  expect(finalizeGuide(tile, raw, input.slice(0, 1), new Map(), 1).places[0].lat).toBe(input[0].lat);
});

test("discovery includes ordinary shops and offices and retains distinct same-name businesses", () => {
  expect(query(b)).toContain('nwr["name"]["shop"]');
  expect(query(b)).toContain('nwr["name"]["office"]');
  expect(query(b)).toContain("out center tags;");
  const raw = input.slice(0, 2).map((p) => ({ ...p, tags: { name: "Same chain" } }));
  expect(placesInTile([...raw, raw[0]], b)).toHaveLength(2);
});

test("a restarted job resumes from the saved partial guide instead of re-researching finished places", async () => {
  let partial: any;
  let calls = 0;
  const run = async (_p: string, _t: number, schema: any) => {
    const ids = schema.properties.places.items.properties.id.enum;
    if (++calls === 2) throw new Error("server restarted");
    return { output: output(input.filter((p) => ids.includes(p.id))), ms: 1 };
  };
  await expect(generateGuide(tile, input, new Map(), "Friday", run as any, (g) => { partial = g; })).rejects.toThrow("server restarted");
  const asked: string[] = [];
  const result = await generateGuide(tile, input, new Map(), "Friday", async (_p, _t, schema: any) => {
    const ids = schema.properties.places.items.properties.id.enum;
    asked.push(...ids);
    return { output: output(input.filter((p) => ids.includes(p.id))), ms: 1 };
  }, undefined, partial);
  expect(asked).toHaveLength(NOTABLE_N - PLACES_PER_BATCH);
  expect(asked).not.toContain(input[0].id);
  expect(result.guide.places).toHaveLength(61);
  expect(result.guide.blocks[0]).toMatchObject({ type: "lede", text: "Nearby businesses" });
});

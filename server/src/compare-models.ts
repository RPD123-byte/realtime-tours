// Dev tool: write one saved block's narrative with each model and put the results side by side.
//   bun src/compare-models.ts apple/3948:30989 haiku sonnet > ../model-comparison.md
import type { StoryPart, TileGuide } from "../../shared/types";
import type { Enriched } from "./enrich";
import type { OsmPlace } from "./osm";
import { Database } from "bun:sqlite";
import { placeSources } from "./db";
import { writeNarrative } from "./story";

const [tileKey = "apple/3948:30989", ...models] = process.argv.slice(2);
const MODELS = models.length ? models : ["haiku", "sonnet"];
// read the saved guide whatever its version: only its places are used
const raw = new Database(new URL("../data/tours.sqlite", import.meta.url).pathname, { readonly: true })
  .query("SELECT guide_json FROM tiles WHERE tile_id = ?").get(tileKey) as { guide_json?: string } | null;
if (!raw?.guide_json) throw new Error(`no saved guide for ${tileKey}`);
const guide = JSON.parse(raw.guide_json) as TileGuide;
if (guide.area) { const { registerAreas } = await import("../../shared/areas"); registerAreas([guide.area]); }
const src = new Map(placeSources(guide.places.map((p) => p.id)).map((s) => [s.id, s]));
const ranked = [...guide.places].sort((a, b) => (b.notability ?? 0) - (a.notability ?? 0));
const osm: OsmPlace[] = ranked.map((p) => ({ id: p.id, name: p.name, lat: p.lat, lng: p.lng, tags: src.get(p.id)?.tags ?? {},
  kind: `place=${p.category}`, icon: p.icon, score: p.notability ?? 0 }));
const enr = new Map<string, Enriched>(osm.map((p) => [p.id, src.get(p.id)?.enriched ?? {}]));
const names = new Map(guide.places.map((p) => [p.id, p.name]));
const words = (parts: StoryPart[]) => parts.reduce((n, p) => n + p.text.split(/\s+/).length, 0);
const show = (parts: StoryPart[]) => parts.map((p) => `- **${p.place_id ? names.get(p.place_id) ?? p.place_id : "(block)"}**: ${p.text}`).join("\n");
const s = (ms?: number) => (ms == null ? "–" : `${(ms / 1000).toFixed(1)} s`);

// one model at a time, so the timings aren't skewed by running together
const runs = [];
for (const model of MODELS) {
  const t0 = Date.now();
  let firstPartMs: number | undefined;
  const r = await writeNarrative(guide.tile_id, osm, enr, (_p, i) => { if (i === 0) firstPartMs = Date.now() - t0; }, { model });
  runs.push({ model, firstPartMs, ...r });
}

const out = [`# Model comparison: narrative for ${tileKey} (${Math.min(osm.length, 70)} places)`, "",
  "| Model | First part ready | Done | Parts | Words | Web searches | Cost |", "|---|---|---|---|---|---|---|"];
for (const r of runs) out.push(`| ${r.model} | ${s(r.firstPartMs)} | ${s(r.ms)} | ${r.parts.length} | ${words(r.parts)} | ${r.webSearches} | $${r.costUsd.toFixed(3)} |`);
for (const r of runs) out.push("", `## ${r.model}`, "", show(r.parts));
console.log(out.join("\n"));

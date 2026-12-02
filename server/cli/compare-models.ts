// Dev tool: write one saved block's narrative with each model and put the results side by side.
//   bun run compare apple/3948:30989 haiku sonnet > ../model-comparison.md
import { registerAreas } from "@shared/areas";
import type { StoryPart, TileGuide } from "@shared/types";
import type { OsmPlace } from "../src/geo/osm";
import type { Enriched } from "../src/pipeline/enrich";
import { writeNarrative } from "../src/pipeline/story";
import { TourStore } from "../src/storage/db";

const [tileKey = "apple/3948:30989", ...models] = process.argv.slice(2);
const MODELS = models.length ? models : ["haiku", "sonnet"];

const store = new TourStore();
try {
  const raw = store.db.query<{ guide_json?: string }>("SELECT guide_json FROM tiles WHERE tile_id = ?").get(tileKey);
  if (!raw?.guide_json) throw new Error(`no saved guide for ${tileKey}`);
  const guide = JSON.parse(raw.guide_json) as TileGuide;
  if (guide.area) registerAreas([guide.area]);

  const src = new Map(store.placeSources(guide.places.map((p) => p.id)).map((s) => [s.id, s]));
  const ranked = [...guide.places].sort((a, b) => (b.notability ?? 0) - (a.notability ?? 0));
  const osm: OsmPlace[] = ranked.map((p) => ({
    id: p.id,
    name: p.name,
    lat: p.lat,
    lng: p.lng,
    tags: src.get(p.id)?.tags ?? {},
    kind: `place=${p.category}`,
    icon: p.icon,
    score: p.notability ?? 0,
  }));
  const enr = new Map<string, Enriched>(osm.map((p) => [p.id, (src.get(p.id)?.enriched as Enriched | undefined) ?? {}]));
  const names = new Map(guide.places.map((p) => [p.id, p.name]));
  const words = (parts: StoryPart[]) => parts.reduce((n, p) => n + p.text.split(/\s+/).length, 0);
  const show = (parts: StoryPart[]) => parts.map((p) => `- **${p.place_id ? names.get(p.place_id) ?? p.place_id : "(block)"}**: ${p.text}`).join("\n");
  const fmtS = (ms?: number) => (ms == null ? "–" : `${(ms / 1000).toFixed(1)} s`);

  const runs = [];
  for (const model of MODELS) {
    const t0 = Date.now();
    let firstPartMs: number | undefined;
    const r = await writeNarrative(
      guide.tile_id,
      osm,
      enr,
      (_p, i) => {
        if (i === 0) firstPartMs = Date.now() - t0;
      },
      { model },
    );
    runs.push({ model, firstPartMs, ...r });
  }

  const out = [
    `# Model comparison: narrative for ${tileKey} (${Math.min(osm.length, 70)} places)`,
    "",
    "| Model | First part ready | Done | Parts | Words | Web searches | Cost |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const r of runs) {
    out.push(`| ${r.model} | ${fmtS(r.firstPartMs)} | ${fmtS(r.ms)} | ${r.parts.length} | ${words(r.parts)} | ${r.webSearches} | $${r.costUsd.toFixed(3)} |`);
  }
  for (const r of runs) out.push("", `## ${r.model}`, "", show(r.parts));
  console.log(out.join("\n"));
} finally {
  store.close();
}

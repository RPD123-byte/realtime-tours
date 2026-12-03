// bun run tile 55.6858 12.5773 [--no-claude]
import { tileBounds, tileIdAt } from "@shared/geo";
import { applePlacesForTile, borrowOsmLinks } from "../src/geo/apple-places";
import { nearbyPlaces } from "../src/geo/nearby";
import { ensureArea } from "../src/geo/places";
import { enrich } from "../src/pipeline/enrich";
import { buildDraft } from "../src/pipeline/guide";
import { rankByNotability } from "../src/pipeline/notability";
import { NARRATIVE_PLACES, writeNarrative } from "../src/pipeline/story";
import { TourStore } from "../src/storage/db";

const [lat, lng] = process.argv.slice(2).map(Number);
const store = new TourStore();
try {
  const id = tileIdAt(lat, lng);
  let t = Date.now();
  const { places: osm } = await applePlacesForTile(id, true);
  borrowOsmLinks(osm, store.rawInBounds(tileBounds(id), 0.0015));
  void ensureArea(id, { store }).catch(() => {});
  console.log(`tile ${id}: ${osm.length} apple places in ${Date.now() - t} ms`, osm.slice(0, 12).map((p) => `${p.name} [${p.kind} ${p.score}]`));
  t = Date.now();
  const enr = await enrich(osm);
  rankByNotability(osm, enr);
  console.log(`enriched in ${Date.now() - t} ms: ${[...enr.values()].filter((e) => e.extract).length} extracts, ${[...enr.values()].filter((e) => e.image).length} images`);
  const draft = buildDraft(id, osm, enr);
  console.log("draft:", JSON.stringify(draft.blocks));
  if (!process.argv.includes("--no-claude")) {
    const nearby = await nearbyPlaces(id, osm.slice(0, NARRATIVE_PLACES).map((p) => p.name), { store });
    console.log(`${nearby.length} nearby places`);
    const r = await writeNarrative(id, osm, enr, undefined, { nearby });
    console.log(`narrative ${r.ms} ms, ${r.webSearches} searches, $${r.costUsd.toFixed(3)}`);
    for (const part of r.parts) console.log(`\n[${part.place_id ?? "block"}] ${part.text}`);
    console.log(`\n${r.parts.reduce((n, p) => n + p.text.split(/\s+/).length, 0)} words; handoff: ${r.handoff ? JSON.stringify(r.handoff) : "none"}`);
  }
} finally {
  store.close();
}

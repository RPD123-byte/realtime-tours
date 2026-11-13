import type { OsmPlace } from "./osm";
import type { Enriched } from "./enrich";
import { buildDraft, buildPrompt, finalizeGuide, schemaForPlaces } from "./guide";
import { runClaude, type ClaudeResult } from "./claude";
import type { TileGuide } from "../../shared/types";
import { tiersFor } from "./notability";

// One Claude response covers at most this many places. Only the block's notable tier is researched up front;
// "lazy" places are researched on demand (researchPlaces) and "minor" ones keep their map facts.
export const PLACES_PER_BATCH = 10;
type Runner = typeof runClaude;

export async function generateGuide(tileId: string, osm: OsmPlace[], enr: Map<string, Enriched>, localTime: string, run: Runner = runClaude,
  onProgress?: (guide: TileGuide, researched: number) => void, prior?: TileGuide | null) {
  const started = Date.now();
  const outputs: any[] = [];
  const records = new Map<string, any>();
  let costUsd = 0, turns = 0, webSearches = 0;
  const quick = buildDraft(tileId, osm, enr);
  // Resume: places already researched in a saved partial guide (narration differs from the quick text) are kept.
  const quickById = new Map(quick.places.map((q) => [q.id, q]));
  for (const p of prior?.places ?? []) {
    const q = quickById.get(p.id);
    const flagged = "unresearched" in p; // older partial guides carry no flag: fall back to comparing with the quick text
    if (q && p.narration?.trim() && p.description?.trim() && (flagged ? !(p as any).unresearched : p.narration !== q.narration)) records.set(p.id, p);
  }
  // keep the earlier batches' lede, take and carousels
  if (records.size && prior) outputs.push({ ...prior, places: [] });
  const compose = () => finalizeGuide(tileId, {
    ...outputs[0],
    places: osm.map((p) => records.get(p.id) ?? { ...quick.places.find((q) => q.id === p.id), unresearched: true }),
    blocks: outputs.flatMap((o, i) => (o.blocks ?? []).filter((b: any) => i === 0 || b.type === "carousel")),
  }, osm, enr, Date.now() - started);
  const tiers = tiersFor(osm);
  const target = osm.filter((p) => tiers.get(p.id) === "notable").sort((a, b) => b.score - a.score);
  for (let offset = 0; offset < target.length; offset += PLACES_PER_BATCH) {
    const batch = target.slice(offset, offset + PLACES_PER_BATCH);
    let missing = batch.filter((p) => !records.has(p.id));
    // Repair omitted or empty records once. Never certify a truncated guide as complete.
    for (let attempt = 0; missing.length && attempt < 2; attempt++) {
      const res: ClaudeResult = await run(buildPrompt(tileId, missing, enr, localTime), 360_000, schemaForPlaces(missing));
      costUsd += res.costUsd ?? 0;
      turns += res.turns ?? 0;
      webSearches += res.webSearches ?? 0;
      outputs.push(res.output);
      const expected = new Set(missing.map((p) => p.id));
      for (const p of res.output.places ?? []) {
        if (!expected.has(p.id) || records.has(p.id)) throw new Error(`Unexpected or duplicate model place: ${p.id}`);
        if (typeof p.description !== "string" || !p.description.trim() || typeof p.narration !== "string" || !p.narration.trim()) continue;
        records.set(p.id, p);
      }
      missing = batch.filter((p) => !records.has(p.id));
    }
    if (missing.length) throw new Error(`Claude omitted ${missing.length} required places after retry`);
    const done = target.filter((p) => records.has(p.id)).length;
    if (done < target.length) onProgress?.({ ...compose(), draft: true }, done);
  }
  const ms = Date.now() - started;
  return { guide: compose(), ms, costUsd, turns, webSearches };
}

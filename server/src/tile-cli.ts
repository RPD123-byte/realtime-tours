// bun run tile 55.6858 12.5773 [--no-claude] [--provider=osm]  -> runs the full pipeline for the tile at that point (no server), prints timings
import { tileIdAt } from "../../shared/geo";
import { provider, providerFor } from "./providers";
import { enrich } from "./enrich";
import { buildDraft } from "./guide";
import { generateGuide } from "./generate";

const [lat, lng] = process.argv.slice(2).map(Number);
const source = provider(providerFor(process.argv.find((a) => a.startsWith("--provider="))?.slice(11)));
const id = tileIdAt(lat, lng);
let t = Date.now();
const { places: osm } = await source.discover(id, true);
source.supplement?.(id, osm);
console.log(`tile ${id}: ${osm.length} ${source.id} places in ${Date.now() - t} ms`, osm.slice(0, 12).map((p) => `${p.name} [${p.kind} ${p.score}]`));
t = Date.now();
const enr = await enrich(osm);
console.log(`enriched in ${Date.now() - t} ms: ${[...enr.values()].filter((e) => e.extract).length} extracts, ${[...enr.values()].filter((e) => e.image).length} images`);
const draft = buildDraft(id, osm, enr);
console.log("draft:", JSON.stringify(draft.blocks));
if (process.argv.includes("--no-claude")) process.exit(0);
const r = await generateGuide(id, osm, enr, new Date().toLocaleString("en-GB", { timeZone: "Europe/Copenhagen" }));
console.log(`claude ${r.ms} ms, ${r.webSearches} searches, $${r.costUsd?.toFixed(3)}`);
console.log(JSON.stringify(r.guide, null, 2));

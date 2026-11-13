import type { GuidePlace, ServerMsg } from "../../shared/types";
import { getTile, placeSources, updateGuide } from "./db";
import type { Enriched } from "./enrich";
import { buildPrompt, schemaForPlaces } from "./guide";
import { runClaude } from "./claude";
import type { OsmPlace } from "./osm";

// On-demand research for a block's "lazy" tier (places ranked 21–70): the phone asks when you tap one or walk up to it.
// Requests within a short window are batched per block; one Claude run at a time so walking never floods the queue.
const BATCH_WINDOW_MS = 1500;
const MAX_BATCH = 8;
type Listener = (msg: ServerMsg) => void;
const wanted = new Map<string, { ids: Set<string>; listeners: Set<Listener> }>(); // tile -> pending
const inFlight = new Set<string>(); // place ids being researched
let busy = false;
let timer: ReturnType<typeof setTimeout> | undefined;

export function requestPlaces(tileId: string, placeIds: string[], l: Listener, run = runClaude) {
  const row = getTile(tileId);
  const guide = row?.status === "ready" ? row.guide : null;
  if (!guide) return; // the notable tier isn't finished yet; the phone asks again later
  const byId = new Map(guide.places.map((p) => [p.id, p]));
  const ids = placeIds.filter((id) => byId.get(id)?.tier === "lazy" && byId.get(id)?.unresearched && !inFlight.has(id));
  if (!ids.length) return;
  const w = wanted.get(tileId) ?? { ids: new Set<string>(), listeners: new Set<Listener>() };
  ids.forEach((id) => w.ids.add(id));
  w.listeners.add(l);
  wanted.set(tileId, w);
  clearTimeout(timer);
  timer = setTimeout(() => void pump(run), BATCH_WINDOW_MS);
}

async function pump(run: typeof runClaude) {
  if (busy) return;
  const next = wanted.entries().next().value as [string, { ids: Set<string>; listeners: Set<Listener> }] | undefined;
  if (!next) return;
  const [tileId, w] = next;
  const ids = [...w.ids].slice(0, MAX_BATCH);
  ids.forEach((id) => { w.ids.delete(id); inFlight.add(id); });
  if (!w.ids.size) wanted.delete(tileId);
  busy = true;
  try {
    await researchInto(tileId, ids, w.listeners, run);
  } catch (err) {
    console.log(`lazy research failed ${tileId}`, String(err).slice(0, 200));
  } finally {
    ids.forEach((id) => inFlight.delete(id));
    busy = false;
    if (wanted.size) void pump(run);
  }
}

export async function researchInto(tileId: string, ids: string[], listeners: Set<Listener>, run = runClaude) {
  const row = getTile(tileId);
  if (!row?.guide) return;
  const base = new Map(row.guide.places.map((p) => [p.id, p]));
  const src = new Map(placeSources(ids).map((s) => [s.id, s]));
  const osm: OsmPlace[] = ids.filter((id) => base.has(id)).map((id) => {
    const p = base.get(id)!;
    return { id, name: p.name, lat: p.lat, lng: p.lng, tags: src.get(id)?.tags ?? {}, kind: `place=${p.category}`, icon: p.icon, score: p.notability ?? 0 };
  });
  if (!osm.length) return;
  const enr = new Map<string, Enriched>(osm.map((p) => [p.id, src.get(p.id)?.enriched ?? {}]));
  const gridId = row.guide.tile_id;
  const localTime = new Date().toLocaleString("en-GB", { timeZone: "Europe/Copenhagen", weekday: "long", hour: "2-digit", minute: "2-digit" });
  const t0 = Date.now();
  const res = await run(buildPrompt(gridId, osm, enr, localTime), 240_000, schemaForPlaces(osm));
  // re-read: another batch may have finished meanwhile
  const latest = getTile(tileId)?.guide ?? row.guide;
  const records = new Map<string, any>((res.output.places ?? []).map((p: any) => [p.id, p]));
  const places: GuidePlace[] = latest.places.map((p) => {
    const r = records.get(p.id);
    if (!r || typeof r.narration !== "string" || !r.narration.trim() || typeof r.description !== "string") return p;
    const { unresearched, ...kept } = p;
    return { ...kept, ...r, id: p.id, name: p.name, lat: p.lat, lng: p.lng, images: p.images, tier: p.tier, notability: p.notability,
      sources: [...new Set([...(r.sources ?? []), ...p.sources])] };
  });
  const guide = { ...latest, places };
  updateGuide(tileId, guide);
  const msg: ServerMsg = { t: "tile_ready", tile_id: tileId, guide };
  for (const l of listeners) { try { l(msg); } catch { /* socket gone */ } }
  console.log(`${new Date().toISOString().slice(11, 23)} lazy   ${tileId} ${records.size}/${osm.length} places in ${Date.now() - t0} ms`);
}

import { ResearchQueue } from "./research-queue";
import { getArea, distanceToArea } from "../../shared/areas";
import { audit } from "./audit";
import type { ServerMsg, StoryPart, TileGuide } from "../../shared/types";
import { getTile, markFailed, saveDraft, saveGuide, upsertPlaces } from "./db";
import type { OsmPlace } from "./osm";
import { enrich, type Enriched } from "./enrich";
import { rankByNotability } from "./notability";
import { buildDraft } from "./guide";
import { NARRATIVE_MODEL, NARRATIVE_PLACES, writeNarrative } from "./story";
import { nearbyPlaces } from "./nearby";
import { parseTileKey, provider } from "./providers";

const gridId = (key: string) => parseTileKey(key).gridId;
const providerOf = (key: string) => provider(parseTileKey(key).provider);

export type Listener = (msg: ServerMsg) => void;

const CONCURRENCY = Number(process.env.CLAUDE_CONCURRENCY || 2);

const subscribers = new Map<string, Set<Listener>>(); // tile_id -> listeners waiting on it
const streamed = new Map<string, StoryPart[]>();
const queue = new ResearchQueue<Listener>(prepare, tileId => {
  streamed.delete(tileId);
  subscribers.delete(tileId);
  audit("generation.cancelled", { tileId, reason: "no current client plan needs this queued block" });
}, CONCURRENCY);
let avgClaudeMs = 60_000;

function emit(tileId: string, msg: ServerMsg) {
  audit("generation.progress", { tileId, message: msg });
  if (msg.t === "story_part") {
    const parts = streamed.get(tileId) ?? [];
    parts[msg.index] = msg.part;
    streamed.set(tileId, parts);
  }
  for (const l of subscribers.get(tileId) ?? []) {
    try { l(msg); } catch { /* socket gone */ }
  }
}

export function unsubscribeAll(l: Listener) {
  for (const set of subscribers.values()) set.delete(l);
  queue.remove(l);
}

function log(...a: unknown[]) {
  console.log(new Date().toISOString().slice(11, 23), ...a);
}

/** Would asking for this tile start new work (it isn't written yet and nobody is writing it)? */
export function needsWork(tileId: string): boolean {
  const row = getTile(tileId);
  return !(row?.status === "ready" && row.guide) && !queue.has(tileId);
}

function subscribe(tileId: string, l: Listener): boolean {
  const row = getTile(tileId);
  if (row?.status === "ready" && row.guide) {
    l({ t: "tile_status", tile_id: tileId, state: "cached" });
    l({ t: "tile_ready", tile_id: tileId, guide: row.guide });
    return false;
  }
  if (!subscribers.has(tileId)) subscribers.set(tileId, new Set());
  subscribers.get(tileId)!.add(l);
  if (row?.draft) l({ t: "tile_ready", tile_id: tileId, guide: row.draft });
  for (const [index, part] of (streamed.get(tileId) ?? []).entries()) l({ t: "story_part", tile_id: tileId, index, part });
  return true;
}

/** Legacy clients can still ask for individual blocks. Updated clients replace their complete plan below. */
export function requestTile(tileId: string, priority: "high" | "normal", l: Listener) {
  if (!subscribe(tileId, l)) return;
  if (priority === "high") providerOf(tileId).promote?.(gridId(tileId));
  queue.append(l, { id: tileId, priority: priority === "high" ? 0 : 1 });
}

export function replaceTilePlan(tileIds: string[], l: Listener, current = tileIds[0]) {
  const wanted = new Set(tileIds);
  for (const [id, set] of subscribers) if (!wanted.has(id)) set.delete(l);
  const requests = tileIds.flatMap((id, index) => subscribe(id, l) ? [{ id, priority: id === current ? 0 : Math.max(1, index) }] : []);
  if (current) providerOf(current).promote?.(gridId(current));
  queue.replace(l, requests);
  const queued = new Set(queue.info().queued);
  for (const { id } of requests) if (queued.has(id)) l({ t: "tile_status", tile_id: id, state: "queued" });
}

async function prepare(tileId: string, priority: number) {
  const t0 = Date.now();
  audit("generation.start", { tileId, priority });
  emit(tileId, { t: "tile_status", tile_id: tileId, state: "running", detail: "places" });
  try {
    const source = providerOf(tileId);
    const { places: discovered, areaCached, complete } = await source.discover(gridId(tileId), priority === 0);
    const area = getArea(gridId(tileId));
    const osm = area ? discovered.filter(p => distanceToArea(area, p) <= 10) : discovered;
    source.supplement?.(gridId(tileId), osm);
    const enr = await enrich(osm);
    rankByNotability(osm, enr); // sets each place's 0–100 notability score and sorts most notable first
    upsertPlaces(tileId, osm.map((p) => ({ ...p, enriched: enr.get(p.id) })));
    const draft = buildDraft(gridId(tileId), osm, enr);
    draft.area = area;
    draft.place_source = source.id;
    draft.discovery_complete = complete;
    draft.generated_ms = Date.now() - t0;
    saveDraft(tileId, draft, osm.map((p) => p.id).sort().join(","));
    emit(tileId, { t: "tile_ready", tile_id: tileId, guide: draft });
    const tDraft = Date.now() - t0;
    log(`draft  ${tileId} ${areaCached ? "(area cached)" : "(area fetched)"} ${osm.length} osm places, ${draft.places.length} kept, ${tDraft} ms`);

    if (draft.places.length === 0) {
      // nothing to write about: the draft is the final answer
      saveGuide(tileId, { ...draft, draft: !complete }, "none", { draft_ms: tDraft });
      emit(tileId, { t: "tile_ready", tile_id: tileId, guide: { ...draft, draft: !complete } });
      return;
    }
    await runJob({ tileId, osm, enr, t0, tDraft, complete });
  } catch (err) {
    log(`FAILED ${tileId} (places)`, String(err));
    markFailed(tileId, String(err));
    emit(tileId, { t: "tile_status", tile_id: tileId, state: "failed", detail: String(err).slice(0, 200) });
  } finally { done(tileId); }
}

type Job = { tileId: string; osm: OsmPlace[]; enr: Map<string, Enriched>; t0: number; tDraft: number; complete: boolean };

async function runJob(job: Job) {
  const { tileId, osm, enr } = job;
  emit(tileId, { t: "tile_status", tile_id: tileId, state: "running", detail: "claude", eta_s: Math.round(avgClaudeMs / 1000) });
  try {
    // the block's narrative: researched, then written; each part goes to any phone already on the block as it's written
    const nearby = await nearbyPlaces(tileId, gridId(tileId), osm.slice(0, NARRATIVE_PLACES).map((p) => p.name));
    const res = await writeNarrative(gridId(tileId), osm, enr,
      (part, index) => emit(tileId, { t: "story_part", tile_id: tileId, index, part }), { nearby });
    if (!res.parts.length) throw new Error("empty narrative");
    avgClaudeMs = avgClaudeMs * 0.7 + res.ms * 0.3;
    const total = Date.now() - job.t0;
    // the cards keep what Apple Maps and Wikipedia gave; partial place coverage stays a quick guide so it can be redone
    const latest = getTile(tileId)?.draft;
    if (!latest) throw new Error("draft vanished");
    const guide: TileGuide = { ...latest, story: res.parts, handoff: res.handoff, draft: !job.complete, generated_ms: total };
    saveGuide(tileId, guide, NARRATIVE_MODEL, { draft_ms: job.tDraft, claude_ms: res.ms, total_ms: total, cost_usd: res.costUsd, web_searches: res.webSearches });
    emit(tileId, { t: "tile_ready", tile_id: tileId, guide });
    log(`final  ${tileId} narrative ${res.parts.length} parts${res.handoff ? `, hands off to ${res.handoff.name}` : ""} (${nearby.length} nearby), total ${total} ms, ${res.webSearches} searches, $${res.costUsd.toFixed(3)}`);
  } catch (err) {
    log(`FAILED ${tileId} (claude)`, String(err).slice(0, 300));
    markFailed(tileId, String(err));
    emit(tileId, { t: "tile_status", tile_id: tileId, state: "failed", detail: "AI step failed; showing the quick version" });
  } finally {
    done(tileId);
  }
}

function done(tileId: string) {
  streamed.delete(tileId);
  subscribers.delete(tileId);
}

export function queueInfo() {
  return { ...queue.info(), avgClaudeMs: Math.round(avgClaudeMs) };
}

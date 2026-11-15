import type { ServerMsg, TileGuide } from "../../shared/types";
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
const inflight = new Set<string>();
const wantHigh = new Set<string>(); // a phone is standing in this tile
type Job = { tileId: string; priority: number; osm: OsmPlace[]; enr: Map<string, Enriched>; t0: number; tDraft: number; complete: boolean };
const queue: Job[] = [];
let running = 0;
let avgClaudeMs = 60_000;

function emit(tileId: string, msg: ServerMsg) {
  for (const l of subscribers.get(tileId) ?? []) {
    try { l(msg); } catch { /* socket gone */ }
  }
}

export function unsubscribeAll(l: Listener) {
  for (const set of subscribers.values()) set.delete(l);
}

function log(...a: unknown[]) {
  console.log(new Date().toISOString().slice(11, 23), ...a);
}

export function requestTile(tileId: string, priority: "high" | "normal", l: Listener) {
  const row = getTile(tileId);
  if (row?.status === "ready" && row.guide) {
    l({ t: "tile_status", tile_id: tileId, state: "cached" });
    l({ t: "tile_ready", tile_id: tileId, guide: row.guide });
    return;
  }
  if (!subscribers.has(tileId)) subscribers.set(tileId, new Set());
  subscribers.get(tileId)!.add(l);
  if (row?.draft) l({ t: "tile_ready", tile_id: tileId, guide: row.draft });

  if (inflight.has(tileId)) {
    // bump priority if a phone is now standing in it
    const j = queue.find((q) => q.tileId === tileId);
    if (priority === "high") { wantHigh.add(tileId); providerOf(tileId).promote?.(gridId(tileId)); if (j) { j.priority = 0; queue.sort((a, b) => a.priority - b.priority || a.t0 - b.t0); pump(); } }
    l({ t: "tile_status", tile_id: tileId, state: j ? "queued" : "running", eta_s: Math.round(avgClaudeMs / 1000) });
    return;
  }
  inflight.add(tileId);
  void prepare(tileId, priority === "high" ? 0 : 1);
}

async function prepare(tileId: string, priority: number) {
  const t0 = Date.now();
  emit(tileId, { t: "tile_status", tile_id: tileId, state: "running", detail: "places" });
  try {
    const source = providerOf(tileId);
    const { places: osm, areaCached, complete } = await source.discover(gridId(tileId), priority === 0 || wantHigh.has(tileId));
    source.supplement?.(gridId(tileId), osm);
    const enr = await enrich(osm);
    rankByNotability(osm, enr); // sets each place's 0–100 notability score and sorts most notable first
    upsertPlaces(tileId, osm.map((p) => ({ ...p, enriched: enr.get(p.id) })));
    const draft = buildDraft(gridId(tileId), osm, enr);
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
      return done(tileId);
    }
    queue.push({ tileId, priority: wantHigh.has(tileId) ? 0 : priority, osm, enr, t0, tDraft, complete });
    queue.sort((a, b) => a.priority - b.priority || a.t0 - b.t0);
    emit(tileId, { t: "tile_status", tile_id: tileId, state: "queued", eta_s: Math.round(((queue.length / CONCURRENCY) + 1) * avgClaudeMs / 1000) });
    pump();
  } catch (err) {
    log(`FAILED ${tileId} (places)`, String(err));
    markFailed(tileId, String(err));
    emit(tileId, { t: "tile_status", tile_id: tileId, state: "failed", detail: String(err).slice(0, 200) });
    done(tileId);
  }
}

function pump() {
  // one extra slot is reserved for the block a phone is standing in (priority 0), so prefetches never block it
  while (queue.length && (running < CONCURRENCY || (queue[0].priority === 0 && running < CONCURRENCY + 1))) {
    const job = queue.shift()!;
    running++;
    void runJob(job).finally(() => { running--; pump(); });
  }
}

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
  inflight.delete(tileId);
  wantHigh.delete(tileId);
  subscribers.delete(tileId);
}

export function queueInfo() {
  return { running, queued: queue.map((q) => q.tileId), inflight: [...inflight], avgClaudeMs: Math.round(avgClaudeMs) };
}

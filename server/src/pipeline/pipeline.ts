import { distanceToArea, getArea } from "@shared/areas";
import type { ServerMsg, StoryPart, TileGuide } from "@shared/types";
import { nearbyPlaces } from "../geo/nearby";
import type { OsmPlace } from "../geo/osm";
import { createProviders, parseTileKey, type ProviderRegistry } from "../providers";
import type { AuditLogger } from "../storage/audit";
import type { TourStore } from "../storage/db";
import { enrich, type Enriched } from "./enrich";
import { buildDraft } from "./guide";
import { rankByNotability } from "./notability";
import { ResearchQueue } from "./research-queue";
import { NARRATIVE_MODEL, NARRATIVE_PLACES, writeNarrative } from "./story";

export type Listener = (msg: ServerMsg) => void;

const gridId = (key: string) => parseTileKey(key).gridId;
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 23), ...a);

type Job = { tileId: string; osm: OsmPlace[]; enr: Map<string, Enriched>; t0: number; tDraft: number; complete: boolean };

export interface TilePipelineOptions {
  store: TourStore;
  audit?: AuditLogger;
  providers?: ProviderRegistry;
  concurrency?: number;
  narrativeModel?: string;
}

export class TilePipeline {
  private readonly store: TourStore;
  private readonly auditLogger?: AuditLogger;
  private readonly providers: ProviderRegistry;
  private readonly subscribers = new Map<string, Set<Listener>>();
  private readonly streamed = new Map<string, StoryPart[]>();
  private readonly queue: ResearchQueue<Listener>;
  private readonly narrativeModel: string;
  private avgClaudeMs = 60_000;

  constructor(opts: TilePipelineOptions) {
    this.store = opts.store;
    this.auditLogger = opts.audit;
    this.providers = opts.providers ?? createProviders(opts.store);
    const concurrency = opts.concurrency ?? Number(process.env.CLAUDE_CONCURRENCY || 2);
    this.narrativeModel = opts.narrativeModel ?? NARRATIVE_MODEL;
    this.queue = new ResearchQueue<Listener>(
      (tileId, priority) => this.prepare(tileId, priority),
      (tileId) => {
        this.streamed.delete(tileId);
        this.subscribers.delete(tileId);
        this.auditLogger?.log("generation.cancelled", { tileId, reason: "no current client plan needs this queued block" });
      },
      concurrency,
    );
  }

  private providerOf(key: string) {
    return this.providers[parseTileKey(key).provider];
  }

  private emit(tileId: string, msg: ServerMsg) {
    this.auditLogger?.log("generation.progress", { tileId, message: msg });
    if (msg.t === "story_part") {
      const parts = this.streamed.get(tileId) ?? [];
      parts[msg.index] = msg.part;
      this.streamed.set(tileId, parts);
    }
    for (const l of this.subscribers.get(tileId) ?? []) {
      try {
        l(msg);
      } catch {
        /* socket gone */
      }
    }
  }

  unsubscribeAll(l: Listener) {
    for (const set of this.subscribers.values()) set.delete(l);
    this.queue.remove(l);
  }

  needsWork(tileId: string): boolean {
    const row = this.store.getTile(tileId);
    return !(row?.status === "ready" && row.guide) && !this.queue.has(tileId);
  }

  private subscribe(tileId: string, l: Listener): boolean {
    const row = this.store.getTile(tileId);
    if (row?.status === "ready" && row.guide) {
      l({ t: "tile_status", tile_id: tileId, state: "cached" });
      l({ t: "tile_ready", tile_id: tileId, guide: row.guide });
      return false;
    }
    if (!this.subscribers.has(tileId)) this.subscribers.set(tileId, new Set());
    this.subscribers.get(tileId)!.add(l);
    if (row?.draft) l({ t: "tile_ready", tile_id: tileId, guide: row.draft });
    for (const [index, part] of (this.streamed.get(tileId) ?? []).entries()) {
      if (part) l({ t: "story_part", tile_id: tileId, index, part });
    }
    return true;
  }

  replaceTilePlan(tileIds: string[], l: Listener, current = tileIds[0]) {
    const wanted = new Set(tileIds);
    for (const [id, set] of this.subscribers) if (!wanted.has(id)) set.delete(l);
    const requests = tileIds.flatMap((id, index) => (this.subscribe(id, l) ? [{ id, priority: id === current ? 0 : Math.max(1, index) }] : []));
    if (current) this.providerOf(current).promote?.(gridId(current));
    this.queue.replace(l, requests);
    const queued = new Set(this.queue.info().queued);
    for (const { id } of requests) if (queued.has(id)) l({ t: "tile_status", tile_id: id, state: "queued" });
  }

  private async prepare(tileId: string, priority: number) {
    const t0 = Date.now();
    this.auditLogger?.log("generation.start", { tileId, priority });
    this.emit(tileId, { t: "tile_status", tile_id: tileId, state: "running", detail: "places" });
    try {
      const source = this.providerOf(tileId);
      const { places: discovered, areaCached, complete } = await source.discover(gridId(tileId), priority === 0);
      const area = getArea(gridId(tileId));
      const osm = area ? discovered.filter((p) => distanceToArea(area, p) <= 10) : discovered;
      source.supplement?.(gridId(tileId), osm);
      const enr = await enrich(osm);
      rankByNotability(osm, enr);
      this.store.upsertPlaces(
        tileId,
        osm.map((p) => ({ ...p, enriched: enr.get(p.id) })),
      );
      const draft = buildDraft(gridId(tileId), osm, enr);
      draft.area = area;
      draft.place_source = source.id;
      draft.discovery_complete = complete;
      draft.generated_ms = Date.now() - t0;
      this.store.saveDraft(tileId, draft, osm.map((p) => p.id).sort().join(","));
      this.emit(tileId, { t: "tile_ready", tile_id: tileId, guide: draft });
      const tDraft = Date.now() - t0;
      log(`draft  ${tileId} ${areaCached ? "(area cached)" : "(area fetched)"} ${osm.length} osm places, ${draft.places.length} kept, ${tDraft} ms`);

      if (draft.places.length === 0) {
        this.store.saveGuide(tileId, { ...draft, draft: !complete }, "none", { draft_ms: tDraft });
        this.emit(tileId, { t: "tile_ready", tile_id: tileId, guide: { ...draft, draft: !complete } });
        return;
      }
      await this.runJob({ tileId, osm, enr, t0, tDraft, complete });
    } catch (err) {
      log(`FAILED ${tileId} (places)`, String(err));
      this.store.markFailed(tileId, String(err));
      this.emit(tileId, { t: "tile_status", tile_id: tileId, state: "failed", detail: String(err).slice(0, 200) });
    } finally {
      this.done(tileId);
    }
  }

  private async runJob(job: Job) {
    const { tileId, osm, enr } = job;
    this.emit(tileId, { t: "tile_status", tile_id: tileId, state: "running", detail: "claude", eta_s: Math.round(this.avgClaudeMs / 1000) });
    try {
      const nearby = await nearbyPlaces(tileId, gridId(tileId), osm.slice(0, NARRATIVE_PLACES).map((p) => p.name), { store: this.store });
      const res = await writeNarrative(
        gridId(tileId),
        osm,
        enr,
        (part, index) => this.emit(tileId, { t: "story_part", tile_id: tileId, index, part }),
        { nearby, model: this.narrativeModel },
      );
      if (!res.parts.length) throw new Error("empty narrative");
      this.avgClaudeMs = this.avgClaudeMs * 0.7 + res.ms * 0.3;
      const total = Date.now() - job.t0;
      const latest = this.store.getTile(tileId)?.draft;
      if (!latest) throw new Error("draft vanished");
      const guide: TileGuide = { ...latest, story: res.parts, handoff: res.handoff, draft: !job.complete, generated_ms: total };
      this.store.saveGuide(tileId, guide, this.narrativeModel, {
        draft_ms: job.tDraft,
        claude_ms: res.ms,
        total_ms: total,
        cost_usd: res.costUsd,
        web_searches: res.webSearches,
      });
      this.emit(tileId, { t: "tile_ready", tile_id: tileId, guide });
      log(
        `final  ${tileId} narrative ${res.parts.length} parts${res.handoff ? `, hands off to ${res.handoff.name}` : ""} (${nearby.length} nearby), total ${total} ms, ${res.webSearches} searches, $${res.costUsd.toFixed(3)}`,
      );
    } catch (err) {
      log(`FAILED ${tileId} (claude)`, String(err).slice(0, 300));
      this.store.markFailed(tileId, String(err));
      this.emit(tileId, { t: "tile_status", tile_id: tileId, state: "failed", detail: "AI step failed; showing the quick version" });
    } finally {
      this.done(tileId);
    }
  }

  private done(tileId: string) {
    this.streamed.delete(tileId);
    this.subscribers.delete(tileId);
  }

  queueInfo() {
    return { ...this.queue.info(), avgClaudeMs: Math.round(this.avgClaudeMs) };
  }
}

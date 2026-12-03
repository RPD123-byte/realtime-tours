import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { tileBounds, TILE_M } from "@shared/geo";
import { GUIDE_VERSION, type TileGuide } from "@shared/types";
import type { OsmPlace } from "../geo/osm";
import type { AuditLogger } from "./audit";
import { SpeechFileStore } from "./speech-store";

const DEFAULT_DB_PATH = resolve(new URL("../../data/tours.sqlite", import.meta.url).pathname);
const DEFAULT_SPEECH_DIR = resolve(new URL("../../data/speech", import.meta.url).pathname);
const TTL_MS = 30 * 24 * 3600 * 1000;

export type TileRow = {
  tile_id: string;
  status: "draft" | "ready" | "failed";
  draft: TileGuide | null;
  guide: TileGuide | null;
  updated_at: number;
};

export type SpeechRow = {
  text: string;
  duration: number;
  skip: number;
  words: { offset: number; start: number }[];
  mp3: Uint8Array;
};

type RawTileRow = {
  tile_id: string;
  status: "draft" | "ready" | "failed";
  draft_json: string | null;
  guide_json: string | null;
  updated_at: number;
};

type RawSpeechMeta = {
  text: string;
  duration: number;
  skip: number;
  words_json: string;
};

const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS tiles (
  tile_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,              -- draft | ready | failed
  draft_json TEXT,
  guide_json TEXT,
  places_hash TEXT,
  model TEXT,
  timings_json TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS places (
  id TEXT PRIMARY KEY,               -- osm:node/123
  rid INTEGER UNIQUE,                -- rowid used by the R*Tree
  tile_id TEXT, name TEXT, lat REAL, lng REAL,
  osm_json TEXT, enriched_json TEXT, updated_at INTEGER
);
CREATE VIRTUAL TABLE IF NOT EXISTS places_rtree USING rtree(rid, min_lat, max_lat, min_lng, max_lng);
CREATE TABLE IF NOT EXISTS osm_areas (area_id TEXT PRIMARY KEY, n INTEGER, fetched_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS osm_raw (
  id TEXT PRIMARY KEY, area_id TEXT, lat REAL, lng REAL, tags_json TEXT
);
CREATE INDEX IF NOT EXISTS osm_raw_ll ON osm_raw(lat, lng);
CREATE TABLE IF NOT EXISTS speech (
  voice TEXT NOT NULL,
  key TEXT NOT NULL,                 -- sha256 of the text; MP3 bytes live in data/speech/<voice>/<shard>/<key>.mp3
  text TEXT NOT NULL,
  duration REAL NOT NULL,
  skip INTEGER NOT NULL,
  words_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (voice, key)
);
`;

export interface TourStoreOptions {
  dbPath?: string;
  speechDir?: string;
  database?: Database;
  speechFiles?: SpeechFileStore;
  audit?: AuditLogger;
}

export class TourStore {
  public readonly db: Database;
  public readonly speechFiles: SpeechFileStore;
  private readonly auditLogger?: AuditLogger;
  private readonly ownsDb: boolean;

  constructor(opts: TourStoreOptions = {}) {
    if (opts.database) {
      this.db = opts.database;
      this.ownsDb = false;
    } else {
      const dbPath = opts.dbPath || DEFAULT_DB_PATH;
      if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
      this.db = new Database(dbPath, { create: true });
      this.ownsDb = true;
    }
    this.speechFiles = opts.speechFiles ?? new SpeechFileStore(opts.speechDir || DEFAULT_SPEECH_DIR);
    this.auditLogger = opts.audit;
    this.db.exec(SCHEMA_SQL);
    // Migrate legacy provider-prefixed tile IDs ("apple/<id>") to bare IDs so existing cached guides stay usable.
    this.db.exec(`
      UPDATE OR IGNORE tiles SET tile_id = substr(tile_id, 7) WHERE tile_id LIKE 'apple/%';
      DELETE FROM tiles WHERE tile_id LIKE 'apple/%';
      UPDATE places SET tile_id = substr(tile_id, 7) WHERE tile_id LIKE 'apple/%';
    `);
  }

  close() {
    if (this.ownsDb) this.db.close();
  }

  // ---- OSM area cache
  areaFetched(areaId: string): boolean {
    const r = this.db.query<{ fetched_at: number }>("SELECT fetched_at FROM osm_areas WHERE area_id = ?").get(areaId);
    return !!r && Date.now() - r.fetched_at < TTL_MS;
  }

  saveArea(areaId: string, raw: { id: string; lat: number; lng: number; tags: Record<string, string> }[], complete = true) {
    const ins = this.db.query("INSERT OR REPLACE INTO osm_raw (id, area_id, lat, lng, tags_json) VALUES (?, ?, ?, ?, ?)");
    const mark = this.db.query("INSERT OR REPLACE INTO osm_areas (area_id, n, fetched_at) VALUES (?, ?, ?)");
    this.db.transaction(() => {
      for (const r of raw) ins.run(r.id, areaId, r.lat, r.lng, JSON.stringify(r.tags));
      if (complete) mark.run(areaId, raw.length, Date.now());
    })();
  }

  rawInBounds(b: { south: number; west: number; north: number; east: number }, padDeg = 0.0003) {
    return this.db
      .query<{ id: string; lat: number; lng: number; tags_json: string }>(
        "SELECT id, lat, lng, tags_json FROM osm_raw WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?",
      )
      .all(b.south - padDeg, b.north + padDeg, b.west - padDeg, b.east + padDeg)
      .map((r) => ({ id: r.id, lat: r.lat, lng: r.lng, tags: JSON.parse(r.tags_json) as Record<string, string> }));
  }

  // ---- Tile guides
  getTile(tileId: string): TileRow | null {
    const r = this.db
      .query<RawTileRow>("SELECT tile_id, status, draft_json, guide_json, updated_at FROM tiles WHERE tile_id = ?")
      .get(tileId);
    if (!r) return null;
    if (Date.now() - r.updated_at > TTL_MS) return null;
    const draft = r.draft_json ? (JSON.parse(r.draft_json) as TileGuide) : null;
    const guide = r.guide_json ? (JSON.parse(r.guide_json) as TileGuide) : null;
    if (draft?.content_version !== GUIDE_VERSION && guide?.content_version !== GUIDE_VERSION) return null;
    return {
      tile_id: r.tile_id,
      status: guide?.content_version === GUIDE_VERSION && guide.discovery_complete !== false ? r.status : "draft",
      updated_at: r.updated_at,
      draft: draft?.content_version === GUIDE_VERSION ? draft : null,
      guide: guide?.content_version === GUIDE_VERSION ? guide : null,
    };
  }

  saveDraft(tileId: string, draft: TileGuide, placesHash: string) {
    this.auditLogger?.log("generation.draft", { tileId, bounds: tileBounds(draft.tile_id), tile_m: TILE_M, guide: draft });
    const now = Date.now();
    this.db
      .query(
        `INSERT INTO tiles (tile_id, status, draft_json, places_hash, created_at, updated_at)
         VALUES (?, 'draft', ?, ?, ?, ?)
         ON CONFLICT(tile_id) DO UPDATE SET draft_json = excluded.draft_json, places_hash = excluded.places_hash,
           status = CASE WHEN tiles.status = 'ready' AND json_extract(tiles.guide_json, '$.content_version') = ${GUIDE_VERSION}
             AND COALESCE(json_extract(tiles.guide_json, '$.discovery_complete'), 1) = 1 THEN 'ready' ELSE 'draft' END,
           updated_at = excluded.updated_at`,
      )
      .run(tileId, JSON.stringify(draft), placesHash, now, now);
  }

  saveGuide(tileId: string, guide: TileGuide, model: string, timings: object) {
    const text = (guide.story ?? []).map((p) => p.text).join(" ");
    this.auditLogger?.log("generation.complete", {
      tileId,
      bounds: tileBounds(guide.tile_id),
      tile_m: TILE_M,
      model,
      timings,
      words: text.trim() ? text.trim().split(/\s+/).length : 0,
      characters: text.length,
      guide,
    });
    this.db
      .query(`UPDATE tiles SET status = 'ready', guide_json = ?, model = ?, timings_json = ?, error = NULL, updated_at = ? WHERE tile_id = ?`)
      .run(JSON.stringify(guide), model, JSON.stringify(timings), Date.now(), tileId);
  }

  markFailed(tileId: string, error: string) {
    this.auditLogger?.log("generation.failed", { tileId, error });
    this.db.query(`UPDATE tiles SET status = 'failed', error = ?, updated_at = ? WHERE tile_id = ?`).run(error.slice(0, 2000), Date.now(), tileId);
  }

  // ---- Spatial places index
  upsertPlaces(tileId: string, places: (OsmPlace & { enriched?: unknown })[]) {
    const ins = this.db.query<{ rowid: number }>(
      `INSERT INTO places (id, tile_id, name, lat, lng, osm_json, enriched_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, lat = excluded.lat, lng = excluded.lng, osm_json = excluded.osm_json,
         enriched_json = COALESCE(excluded.enriched_json, places.enriched_json), updated_at = excluded.updated_at
       RETURNING rowid`,
    );
    const rt = this.db.query(`INSERT OR REPLACE INTO places_rtree (rid, min_lat, max_lat, min_lng, max_lng) VALUES (?, ?, ?, ?, ?)`);
    const tx = this.db.transaction(() => {
      for (const p of places) {
        const row = ins.get(p.id, tileId, p.name, p.lat, p.lng, JSON.stringify(p.tags), p.enriched ? JSON.stringify(p.enriched) : null, Date.now());
        if (row) rt.run(row.rowid, p.lat, p.lat, p.lng, p.lng);
      }
    });
    tx();
  }

  placesNear(lat: number, lng: number, radiusM: number) {
    const dLat = radiusM / 111_320;
    const dLng = radiusM / (111_320 * Math.cos((lat * Math.PI) / 180));
    return this.db
      .query<{ id: string; name: string; lat: number; lng: number; tile_id: string }>(
        `SELECT p.id, p.name, p.lat, p.lng, p.tile_id FROM places_rtree r JOIN places p ON p.rowid = r.rid
         WHERE r.min_lat >= ? AND r.max_lat <= ? AND r.min_lng >= ? AND r.max_lng <= ?`,
      )
      .all(lat - dLat, lat + dLat, lng - dLng, lng + dLng);
  }

  placesInBox(south: number, west: number, north: number, east: number) {
    return this.db
      .query<{ id: string; name: string; lat: number; lng: number; osm_json: string | null; enriched_json: string | null }>(
        `SELECT p.id, p.name, p.lat, p.lng, p.osm_json, p.enriched_json FROM places_rtree r JOIN places p ON p.rowid = r.rid
         WHERE r.min_lat >= ? AND r.max_lat <= ? AND r.min_lng >= ? AND r.max_lng <= ?`,
      )
      .all(south, north, west, east)
      .map((r) => ({
        id: r.id,
        name: r.name,
        lat: r.lat,
        lng: r.lng,
        tags: (r.osm_json ? JSON.parse(r.osm_json) : {}) as Record<string, string>,
        enriched: r.enriched_json ? JSON.parse(r.enriched_json) : undefined,
      }));
  }

  stats() {
    return this.db.query<{ status: string; n: number }>(`SELECT status, COUNT(*) AS n FROM tiles GROUP BY status`).all();
  }

  recentTiles(limit = 20) {
    return this.db
      .query<{ tile_id: string; status: string; model: string | null; timings_json: string | null; error: string | null; updated_at: number }>(
        `SELECT tile_id, status, model, timings_json, error, updated_at FROM tiles ORDER BY updated_at DESC LIMIT ?`,
      )
      .all(limit);
  }

  placeSources(ids: string[]): { id: string; tags: Record<string, string>; enriched: unknown }[] {
    if (!ids.length) return [];
    return this.db
      .query<{ id: string; osm_json: string | null; enriched_json: string | null }>(
        `SELECT id, osm_json, enriched_json FROM places WHERE id IN (${ids.map(() => "?").join(",")})`,
      )
      .all(...ids)
      .map((r) => ({
        id: r.id,
        tags: r.osm_json ? (JSON.parse(r.osm_json) as Record<string, string>) : {},
        enriched: r.enriched_json ? JSON.parse(r.enriched_json) : undefined,
      }));
  }

  // ---- Narration audio: metadata in SQLite, MP3 bytes in data/speech/<voice>/<shard>/<key>.mp3
  getSpeech(voice: string, key: string): SpeechRow | null {
    const r = this.db
      .query<RawSpeechMeta>("SELECT text, duration, skip, words_json FROM speech WHERE voice = ? AND key = ?")
      .get(voice, key);
    if (!r) return null;
    const mp3 = this.speechFiles.read(voice, key);
    if (!mp3) return null;
    return {
      text: r.text,
      duration: r.duration,
      skip: r.skip,
      words: JSON.parse(r.words_json) as { offset: number; start: number }[],
      mp3,
    };
  }

  hasSpeech(voice: string, key: string): boolean {
    if (!this.speechFiles.has(voice, key)) return false;
    return !!this.db.query("SELECT 1 FROM speech WHERE voice = ? AND key = ?").get(voice, key);
  }

  saveSpeech(voice: string, key: string, s: SpeechRow) {
    this.speechFiles.write(voice, key, s.mp3);
    this.db
      .query(
        `INSERT OR IGNORE INTO speech (voice, key, text, duration, skip, words_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(voice, key, s.text, s.duration, s.skip, JSON.stringify(s.words), Date.now());
  }

  readyGuides(): TileGuide[] {
    return this.db
      .query<{ guide_json: string }>(`SELECT guide_json FROM tiles WHERE status = 'ready' AND guide_json IS NOT NULL ORDER BY updated_at DESC`)
      .all()
      .map((r) => JSON.parse(r.guide_json) as TileGuide)
      .filter((g) => g.content_version === GUIDE_VERSION && !!g.story?.length);
  }
}

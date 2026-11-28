import { audit } from "./audit";
import { tileBounds, TILE_M } from "../../shared/geo";
import { mkdirSync } from "node:fs";
import { Database } from "bun:sqlite";
import type { TileGuide } from "../../shared/types";
import { GUIDE_VERSION } from "../../shared/types";
import type { OsmPlace } from "./osm";

mkdirSync(new URL("../data/", import.meta.url), { recursive: true });
const db = new Database(process.env.TOURS_DB_PATH || new URL("../data/tours.sqlite", import.meta.url).pathname, { create: true });
db.exec(`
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
`);

// ---- OSM area cache: Overpass is fetched per ~1 km area once, tiles are then answered from SQLite.
export function areaFetched(areaId: string): boolean {
  const r = db.query("SELECT fetched_at FROM osm_areas WHERE area_id = ?").get(areaId) as any;
  return !!r && Date.now() - r.fetched_at < TTL_MS;
}

export function saveArea(areaId: string, raw: { id: string; lat: number; lng: number; tags: Record<string, string> }[], complete = true) {
  const ins = db.query("INSERT OR REPLACE INTO osm_raw (id, area_id, lat, lng, tags_json) VALUES (?, ?, ?, ?, ?)");
  db.transaction(() => {
    for (const r of raw) ins.run(r.id, areaId, r.lat, r.lng, JSON.stringify(r.tags));
    if (complete) db.query("INSERT OR REPLACE INTO osm_areas (area_id, n, fetched_at) VALUES (?, ?, ?)").run(areaId, raw.length, Date.now());
  })();
}

export function rawInBounds(b: { south: number; west: number; north: number; east: number }, padDeg = 0.0003) {
  return (db.query("SELECT id, lat, lng, tags_json FROM osm_raw WHERE lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?")
    .all(b.south - padDeg, b.north + padDeg, b.west - padDeg, b.east + padDeg) as any[])
    .map((r) => ({ id: r.id, lat: r.lat, lng: r.lng, tags: JSON.parse(r.tags_json) }));
}

const TTL_MS = 30 * 24 * 3600 * 1000;

export type TileRow = {
  tile_id: string; status: "draft" | "ready" | "failed";
  draft: TileGuide | null; guide: TileGuide | null; updated_at: number;
};

export function getTile(tileId: string): TileRow | null {
  const r = db.query("SELECT * FROM tiles WHERE tile_id = ?").get(tileId) as any;
  if (!r) return null;
  if (Date.now() - r.updated_at > TTL_MS) return null;
  const draft = r.draft_json ? JSON.parse(r.draft_json) : null;
  const guide = r.guide_json ? JSON.parse(r.guide_json) : null;
  if (draft?.content_version !== GUIDE_VERSION && guide?.content_version !== GUIDE_VERSION) return null;
  return {
    tile_id: r.tile_id, status: guide?.content_version === GUIDE_VERSION && guide.discovery_complete !== false ? r.status : "draft", updated_at: r.updated_at,
    draft: draft?.content_version === GUIDE_VERSION ? draft : null,
    guide: guide?.content_version === GUIDE_VERSION ? guide : null,
  };
}

export function saveDraft(tileId: string, draft: TileGuide, placesHash: string) {
  audit("generation.draft", { tileId, bounds: tileBounds(draft.tile_id), tile_m: TILE_M, guide: draft });
  const now = Date.now();
  db.query(`INSERT INTO tiles (tile_id, status, draft_json, places_hash, created_at, updated_at)
            VALUES (?, 'draft', ?, ?, ?, ?)
            ON CONFLICT(tile_id) DO UPDATE SET draft_json = excluded.draft_json, places_hash = excluded.places_hash,
              status = CASE WHEN tiles.status = 'ready' AND json_extract(tiles.guide_json, '$.content_version') = ${GUIDE_VERSION}
                AND COALESCE(json_extract(tiles.guide_json, '$.discovery_complete'), 1) = 1 THEN 'ready' ELSE 'draft' END,
              updated_at = excluded.updated_at`)
    .run(tileId, JSON.stringify(draft), placesHash, now, now);
}

export function saveGuide(tileId: string, guide: TileGuide, model: string, timings: object) {
  const text = (guide.story ?? []).map(p => p.text).join(" ");
  audit("generation.complete", { tileId, bounds: tileBounds(guide.tile_id), tile_m: TILE_M, model, timings,
    words: text.trim() ? text.trim().split(/\s+/).length : 0, characters: text.length, guide });
  db.query(`UPDATE tiles SET status = 'ready', guide_json = ?, model = ?, timings_json = ?, error = NULL, updated_at = ? WHERE tile_id = ?`)
    .run(JSON.stringify(guide), model, JSON.stringify(timings), Date.now(), tileId);
}

export function markFailed(tileId: string, error: string) {
  audit("generation.failed", { tileId, error });
  db.query(`UPDATE tiles SET status = 'failed', error = ?, updated_at = ? WHERE tile_id = ?`).run(error.slice(0, 2000), Date.now(), tileId);
}

export function upsertPlaces(tileId: string, places: (OsmPlace & { enriched?: unknown })[]) {
  const ins = db.query(`INSERT INTO places (id, tile_id, name, lat, lng, osm_json, enriched_json, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET name = excluded.name, lat = excluded.lat, lng = excluded.lng, osm_json = excluded.osm_json,
        enriched_json = COALESCE(excluded.enriched_json, places.enriched_json), updated_at = excluded.updated_at
      RETURNING rowid`);
  const rt = db.query(`INSERT OR REPLACE INTO places_rtree (rid, min_lat, max_lat, min_lng, max_lng) VALUES (?, ?, ?, ?, ?)`);
  const tx = db.transaction(() => {
    for (const p of places) {
      const row = ins.get(p.id, tileId, p.name, p.lat, p.lng, JSON.stringify(p.tags), p.enriched ? JSON.stringify(p.enriched) : null, Date.now()) as any;
      rt.run(row.rowid, p.lat, p.lat, p.lng, p.lng);
    }
  });
  tx();
}

export function placesNear(lat: number, lng: number, radiusM: number) {
  const dLat = radiusM / 111_320;
  const dLng = radiusM / (111_320 * Math.cos((lat * Math.PI) / 180));
  return db.query(`SELECT p.id, p.name, p.lat, p.lng, p.tile_id FROM places_rtree r JOIN places p ON p.rowid = r.rid
                   WHERE r.min_lat >= ? AND r.max_lat <= ? AND r.min_lng >= ? AND r.max_lng <= ?`)
    .all(lat - dLat, lat + dLat, lng - dLng, lng + dLng);
}

/** Every stored place in a lat/lng box, with its map tags and enrichment, whatever guide version its block has. */
export function placesInBox(south: number, west: number, north: number, east: number) {
  return (db.query(`SELECT p.id, p.name, p.lat, p.lng, p.osm_json, p.enriched_json FROM places_rtree r JOIN places p ON p.rowid = r.rid
                    WHERE r.min_lat >= ? AND r.max_lat <= ? AND r.min_lng >= ? AND r.max_lng <= ?`).all(south, north, west, east) as any[])
    .map((r) => ({ id: r.id as string, name: r.name as string, lat: r.lat as number, lng: r.lng as number,
      tags: (r.osm_json ? JSON.parse(r.osm_json) : {}) as Record<string, string>, enriched: r.enriched_json ? JSON.parse(r.enriched_json) : undefined }));
}

export function stats() {
  return db.query(`SELECT status, COUNT(*) AS n FROM tiles GROUP BY status`).all();
}

export function recentTiles(limit = 20) {
  return db.query(`SELECT tile_id, status, model, timings_json, error, updated_at FROM tiles ORDER BY updated_at DESC LIMIT ?`).all(limit);
}

/** Stored map tags and enrichment for places. */
export function placeSources(ids: string[]): { id: string; tags: Record<string, string>; enriched: any }[] {
  if (!ids.length) return [];
  return (db.query(`SELECT id, osm_json, enriched_json FROM places WHERE id IN (${ids.map(() => "?").join(",")})`).all(...ids) as any[])
    .map((r) => ({ id: r.id, tags: r.osm_json ? JSON.parse(r.osm_json) : {}, enriched: r.enriched_json ? JSON.parse(r.enriched_json) : undefined }));
}

// ---- Narration audio (speech.ts): each sentence rendered once on this Mac, kept with its exact words.
db.exec(`
CREATE TABLE IF NOT EXISTS speech (
  voice TEXT NOT NULL, key TEXT NOT NULL,   -- key: sha256 of the text
  text TEXT NOT NULL, duration REAL NOT NULL, skip INTEGER NOT NULL, words_json TEXT NOT NULL,
  mp3 BLOB NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (voice, key)
);
`);
export type SpeechRow = { text: string; duration: number; skip: number; words: { offset: number; start: number }[]; mp3: Uint8Array };

export function getSpeech(voice: string, key: string): SpeechRow | null {
  const r = db.query("SELECT text, duration, skip, words_json, mp3 FROM speech WHERE voice = ? AND key = ?").get(voice, key) as any;
  return r ? { text: r.text, duration: r.duration, skip: r.skip, words: JSON.parse(r.words_json), mp3: r.mp3 } : null;
}
export function hasSpeech(voice: string, key: string): boolean {
  return !!db.query("SELECT 1 FROM speech WHERE voice = ? AND key = ?").get(voice, key);
}
export function saveSpeech(voice: string, key: string, s: SpeechRow) {
  db.query(`INSERT OR IGNORE INTO speech (voice, key, text, duration, skip, words_json, mp3, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(voice, key, s.text, s.duration, s.skip, JSON.stringify(s.words), s.mp3, Date.now());
}
/** Every finished guide, most recently written first (for rendering their narration ahead). */
export function readyGuides(): TileGuide[] {
  return (db.query(`SELECT guide_json FROM tiles WHERE status = 'ready' AND guide_json IS NOT NULL ORDER BY updated_at DESC`).all() as any[])
    .map((r) => JSON.parse(r.guide_json) as TileGuide)
    .filter((g) => g.content_version === GUIDE_VERSION && !!g.story?.length);
}

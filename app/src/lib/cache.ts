import { openDatabaseSync, type SQLiteDatabase } from "expo-sqlite";
import type { TileGuide } from "../../shared/types";
import { GUIDE_VERSION } from "../../shared/types";
import { MAP_SOURCE } from "./mapSource";

const TTL = 30 * 24 * 3600 * 1000;
let db: SQLiteDatabase | undefined;
function database() {
  if (!db) {
    db = openDatabaseSync("tours-cache.sqlite");
    db.execSync(`PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS guides (tile_id TEXT PRIMARY KEY, draft INTEGER NOT NULL, json TEXT NOT NULL, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    // guides from an older version are never shown again, so they don't stay on the phone either
    db.runSync("DELETE FROM guides WHERE COALESCE(json_extract(json, '$.content_version'), 0) != ?", GUIDE_VERSION);
  }
  return db;
}

export function cachedGuides(): TileGuide[] {
  const d = database();
  d.runSync("DELETE FROM guides WHERE updated_at < ?", Date.now() - TTL);
  return d.getAllSync<{ json: string }>("SELECT json FROM guides ORDER BY updated_at DESC LIMIT 300")
    .flatMap((row) => { try { const guide = JSON.parse(row.json) as TileGuide; return guide.content_version === GUIDE_VERSION && (guide.place_source ?? "osm") === MAP_SOURCE ? [guide] : []; } catch { return []; } });
}

export function cacheGuide(guide: TileGuide) {
  const d = database();
  d.runSync(`INSERT INTO guides (tile_id, draft, json, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(tile_id) DO UPDATE SET draft = excluded.draft, json = excluded.json, updated_at = excluded.updated_at
    WHERE COALESCE(json_extract(guides.json, '$.content_version'), 0) < COALESCE(json_extract(excluded.json, '$.content_version'), 0)
      OR (COALESCE(json_extract(guides.json, '$.content_version'), 0) = COALESCE(json_extract(excluded.json, '$.content_version'), 0)
        AND (COALESCE(json_extract(guides.json, '$.place_source'), 'osm') != COALESCE(json_extract(excluded.json, '$.place_source'), 'osm')
          OR guides.draft >= excluded.draft))`, guide.tile_id, Number(guide.draft), JSON.stringify(guide), Date.now());
  d.runSync("DELETE FROM guides WHERE tile_id NOT IN (SELECT tile_id FROM guides ORDER BY updated_at DESC LIMIT 300)");
}

/** A small saved value (null removes it). Kept across launches, unlike everything held in memory. */
export function getSetting(key: string): string | null {
  return database().getFirstSync<{ value: string }>("SELECT value FROM settings WHERE key = ?", key)?.value ?? null;
}
export function setSetting(key: string, value: string | null) {
  const d = database();
  if (value == null) d.runSync("DELETE FROM settings WHERE key = ?", key);
  else d.runSync("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
}

export function deviceId(): string {
  const d = database();
  const existing = d.getFirstSync<{ value: string }>("SELECT value FROM settings WHERE key = 'device_id'");
  if (existing) return existing.value;
  const id = `phone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  d.runSync("INSERT INTO settings (key, value) VALUES ('device_id', ?)", id);
  return id;
}

// Separate from the disposable guide cache. Retain history, including uploaded events.
export function appendDiagnostic(json: string) {
  const d = database();
  d.execSync("CREATE TABLE IF NOT EXISTS diagnostics (id INTEGER PRIMARY KEY AUTOINCREMENT, json TEXT NOT NULL, uploaded INTEGER NOT NULL DEFAULT 0)");
  d.runSync("INSERT INTO diagnostics (json) VALUES (?)", json);
}
export function pendingDiagnostics() {
  const d = database();
  d.execSync("CREATE TABLE IF NOT EXISTS diagnostics (id INTEGER PRIMARY KEY AUTOINCREMENT, json TEXT NOT NULL, uploaded INTEGER NOT NULL DEFAULT 0)");
  return d.getAllSync<{ id: number; json: string }>("SELECT id, json FROM diagnostics WHERE uploaded = 0 ORDER BY id LIMIT 50");
}
export function acknowledgeDiagnostics(ids: number[]) {
  if (ids.length) database().runSync(`UPDATE diagnostics SET uploaded = 1 WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids);
}

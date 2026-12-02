import { activeAreaId } from "../../shared/areas";
import { distanceM, type Fix } from "../../shared/geo";
import type { TileGuide } from "../../shared/types";
import { getSetting, setSetting } from "./cache";
import { recordDiagnostic } from "./diagnostics";

/**
 * A pause you made is kept until you press play, or until you've clearly walked into another block with another
 * summary: then that block's story may start by itself. Nothing else lifts it: not the app going to the background
 * or coming back, the phone locking, a reconnect, the guide being sent again, a repaired voice, GPS jitter, nor
 * iOS ending the app while it was paused (it's persisted in SQLite settings).
 */
export type PauseScope = { area: string | null; summary: string; lat: number; lng: number; at: number };

const PAUSE_KEY = "user_pause";
const RELEASE_FIXES = 2; // precise fixes in the new block, one after another
const RELEASE_ACC_M = 25;
const isBlock = (id?: string | null) => !!id && id.startsWith("block-");
const summaryOf = (g?: TileGuide) => (g?.summary || g?.tile_narration || g?.area?.name || "").trim();

export function createPauseScope() {
  let scope: PauseScope | null = null;
  let releaseRun: { area: string; n: number } | null = null;
  let confirmedArea: string | null = null;

  function save(next: PauseScope | null) {
    scope = next;
    releaseRun = null;
    try {
      setSetting(PAUSE_KEY, next ? JSON.stringify(next) : null);
    } catch {
      /* kept in memory at least */
    }
  }

  function load() {
    try {
      const v = getSetting(PAUSE_KEY);
      scope = v ? (JSON.parse(v) as PauseScope) : null;
    } catch {
      scope = null;
    }
    if (scope) recordDiagnostic("playback.pause_restored", { scope });
  }

  /** Record which block (and summary) you paused in. */
  function note(args: {
    itemKey?: string;
    itemTileId?: string;
    lastFix: Fix | null;
    lastGuide?: TileGuide;
    guides: ReadonlyMap<string, TileGuide>;
  }) {
    const tile = args.itemTileId ?? args.lastGuide?.tile_id ?? null;
    // Scope to the block you're standing in (not the one the story is about), so a trailing story from the block
    // behind you doesn't let the next two fixes immediately lift your pause.
    const here = args.lastFix ? activeAreaId(args.lastFix, confirmedArea) : null;
    const area = isBlock(here) ? here : isBlock(tile) ? tile : null;
    const g = (area && args.guides.get(area)) || args.lastGuide;
    confirmedArea = area;
    save({ area, summary: summaryOf(g), lat: args.lastFix?.lat ?? 0, lng: args.lastFix?.lng ?? 0, at: Date.now() });
    recordDiagnostic("playback.user_pause", { scope, key: args.itemKey });
  }

  /** Lifts the pause once you're confirmed in another block with a different summary. */
  function checkRelease(fix: Fix, guide: TileGuide | undefined, guides: ReadonlyMap<string, TileGuide>): boolean {
    if (!scope) return false;
    const area = activeAreaId(fix, confirmedArea);
    if (fix.acc == null || fix.acc > RELEASE_ACC_M || !isBlock(area) || area === scope.area) {
      releaseRun = null;
      return false;
    }
    releaseRun = releaseRun?.area === area ? { area, n: releaseRun.n + 1 } : { area, n: 1 };
    if (releaseRun.n < RELEASE_FIXES) return false;
    confirmedArea = area;
    const g = guides.get(area) ?? (guide?.tile_id === area ? guide : undefined);
    if (!g) return false;
    const summary = summaryOf(g);
    if (!summary || summary === scope.summary) return false;
    if (!scope.area && distanceM(fix, scope) < 60) return false;
    recordDiagnostic("playback.pause_released", { from: scope, to: area });
    save(null);
    return true;
  }

  return {
    get: () => scope,
    confirmedArea: () => confirmedArea,
    load,
    save,
    note,
    checkRelease,
  };
}

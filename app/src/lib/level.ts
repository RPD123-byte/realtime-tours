import { distanceM, type Fix, type LatLng } from "../../shared/geo";

// Street level vs. up in a building (or down in the metro), from the barometer.
//  - The baseline is your altitude when you enter a block: you got there on foot, so you're on the street.
//  - Walking briskly with a good GPS fix re-anchors the baseline, so the street can slope.
//  - "Up" needs ≥ UP_M of climb that's steeper than any street (stairs/lifts: metres of rise over a few metres
//    of walking; a hill: a few metres over tens of metres). Back to street level within BACK_M.
export type Level = "street" | "up" | "down";
export type LevelState = { level: Level; rise: number };
export const UP_M = 4; // a bit more than one storey
const BACK_M = 2;
const STEEPER_THAN = 0.15; // rise per metre walked; streets are almost all under 10%
const OUTDOOR_SPEED = 0.7; // m/s
const OUTDOOR_ACC = 15; // m

export function createLevelTracker(onChange?: (s: LevelState) => void) {
  let base: { alt: number; at: LatLng; tile: string } | null = null;
  let alt: number | null = null;
  let fix: Fix | null = null;
  let tile: string | null = null;
  let state: LevelState = { level: "street", rise: 0 };

  function evaluate() {
    if (alt == null || !fix || !tile) return;
    if (!base || base.tile !== tile) { base = { alt, at: fix, tile }; set({ level: "street", rise: 0 }); return; } // new block: on the street
    const rise = alt - base.alt;
    const walked = distanceM(base.at, fix);
    if (state.level === "street") {
      if (Math.abs(rise) >= UP_M && Math.abs(rise) > STEEPER_THAN * walked) return set({ level: rise > 0 ? "up" : "down", rise });
      const outdoors = (fix.speed ?? 0) >= OUTDOOR_SPEED && fix.acc != null && fix.acc <= OUTDOOR_ACC;
      if (outdoors) base = { alt, at: fix, tile }; // follow the slope of the street
      state = { level: "street", rise };
    } else if (Math.abs(rise) < BACK_M) set({ level: "street", rise });
    else state = { ...state, rise };
  }
  function set(s: LevelState) {
    const changed = s.level !== state.level;
    state = s;
    if (changed) onChange?.(s);
  }
  return {
    /** Every GPS fix, with the block it's in. */
    position(f: Fix, tileId: string) { fix = f; tile = tileId; evaluate(); },
    /** Altitude in metres from any consistent reference (barometric relative altitude is fine). */
    altitude(a: number) { alt = a; evaluate(); },
    get: () => state,
  };
}

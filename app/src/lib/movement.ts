import { useSyncExternalStore } from "react";
import { getPace, onPace } from "./location";
import type { Pace } from "./pace";
import { useStore } from "./store";

/**
 * On foot or on a bike, and how fast, for the reader's Sprinter and speed label. Both come from the GPS: the pace
 * tracker (pace.ts) decides walking or cycling, the latest fix says the speed. The dev sheet can pin the pace for
 * testing; nothing else does.
 */
export type PaceOverride = "auto" | "walk" | "bike";
let override: PaceOverride = "auto";
const subs = new Set<() => void>();
export function setPaceOverride(v: PaceOverride) { override = v; subs.forEach((f) => f()); }
export const paceOverride = () => override;
export const usePaceOverride = () => useSyncExternalStore((cb) => { subs.add(cb); return () => subs.delete(cb); }, () => override);

function usePace(): Pace {
  return useSyncExternalStore(onPace, getPace);
}

export type Movement = { riding: boolean; speedMps: number | null; pace: Pace };
export function useMovement(): Movement {
  const pace = usePace();
  const o = usePaceOverride();
  const speed = useStore((s) => (s.fix?.speed != null && s.fix.speed >= 0 ? s.fix.speed : null));
  const p: Pace = o === "auto" ? pace : o;
  return { riding: p === "bike", speedMps: p === "still" ? 0 : speed, pace: p };
}

/** "4.8 km/h" (one decimal under 10). */
export function speedLabel(mps: number | null): string | null {
  if (mps == null) return null;
  const k = mps * 3.6;
  if (k < 1) return "Standing";
  return `${k < 10 ? k.toFixed(1) : Math.round(k)} km/h`;
}

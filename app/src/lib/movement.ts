import { useSyncExternalStore } from "react";
import { getPace, onPace } from "./location";
import type { Pace } from "./pace";
import { useStore } from "./store";

/**
 * On foot or on a bike, and how fast, for the reader's Sprinter and speed label. Both come from the GPS:
 * the pace tracker (`pace.ts`) decides still / walking / cycling, and the latest fix provides speed.
 */
export type Movement = { riding: boolean; speedMps: number | null; pace: Pace };

export function useMovement(): Movement {
  const pace = useSyncExternalStore(onPace, getPace);
  const speed = useStore((s) => (s.fix?.speed != null && s.fix.speed >= 0 ? s.fix.speed : null));
  return { riding: pace === "bike", speedMps: pace === "still" ? 0 : speed, pace };
}

/** "4.8 km/h" (one decimal under 10). */
export function speedLabel(mps: number | null): string | null {
  if (mps == null) return null;
  const k = mps * 3.6;
  if (k < 1) return "Standing";
  return `${k < 10 ? k.toFixed(1) : Math.round(k)} km/h`;
}

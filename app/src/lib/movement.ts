import { useMemo, useSyncExternalStore } from "react";
import { getPace, onPace } from "./location";
import type { Pace } from "./pace";
import { useStore } from "./store";

/**
 * On foot or on a bike, and how fast, for the reader's Sprinter and speed label. Both come from the GPS:
 * the pace tracker (`pace.ts`) decides still / walking / cycling, and the latest fix provides speed.
 */
export type Movement = { riding: boolean; speedMps: number | null; pace: Pace };

/** Quantize raw GPS speed to display precision (0.1 km/h under 10, 1 km/h above) so micro-jitter doesn't re-render UI. */
function quantizedSpeed(raw: number | null | undefined): number | null {
  if (raw == null || raw < 0) return null;
  const kmh = raw * 3.6;
  if (kmh < 1) return 0;
  const roundedKmh = kmh < 10 ? Math.round(kmh * 10) / 10 : Math.round(kmh);
  return roundedKmh / 3.6;
}

export function useMovement(): Movement {
  const pace = useSyncExternalStore(onPace, getPace);
  const speed = useStore((s) => (pace === "still" ? 0 : quantizedSpeed(s.fix?.speed)));
  return useMemo(() => ({ riding: pace === "bike", speedMps: pace === "still" ? 0 : speed, pace }), [pace, speed]);
}

/** "4.8 km/h" (one decimal under 10). */
export function speedLabel(mps: number | null): string | null {
  if (mps == null) return null;
  const k = mps * 3.6;
  if (k < 1) return "Standing";
  return `${k < 10 ? k.toFixed(1) : Math.round(k)} km/h`;
}

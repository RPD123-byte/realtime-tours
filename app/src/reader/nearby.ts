import { distanceM } from "../../shared/geo";
import type { GuidePlace } from "../../shared/types";
import { findMentions } from "../lib/inline";

/** "40 m", "1.2 km". */
export function distanceLabel(d: number | null | undefined): string | null {
  if (d == null || !Number.isFinite(d)) return null;
  if (d < 995) return `${Math.max(10, Math.round(d / 10) * 10)} m`;
  return `${(d / 1000).toFixed(1)} km`;
}

/** Places this close to one that already has a street view are the same building (shops at one address): no second picture. */
export const SAME_BUILDING_M = 15;

/**
 * Where a street view goes in each part: right after the first time the story names each place (once per story). A place
 * within SAME_BUILDING_M of one already pictured in the story keeps its name but gets no picture: it would be the same view.
 */
export type InlinePlace = { at: number; place: GuidePlace };
export function inlinePlaces(parts: string[], places: GuidePlace[]): InlinePlace[][] {
  const shown = new Set<string>();
  const pictured: GuidePlace[] = [];
  return parts.map((text) => {
    const found: InlinePlace[] = [];
    for (const m of findMentions(text, places)) {
      const p = m.places[0] as GuidePlace;
      if (!p || shown.has(p.id)) continue;
      shown.add(p.id);
      if (pictured.some((q) => distanceM(q, p) <= SAME_BUILDING_M)) continue;
      pictured.push(p);
      found.push({ at: m.at, place: p });
    }
    return found;
  });
}

/** The Apple Maps id the native Look Around asks for ("apple:XYZ" → "XYZ"). */
export const appleId = (placeId: string) => placeId.match(/^apple:([A-Za-z0-9]{6,64})$/)?.[1] ?? null;

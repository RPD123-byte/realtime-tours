import { distanceM, type LatLng } from "../../shared/geo";
import type { GuidePlace, TileGuide } from "../../shared/types";
import { findMentions } from "../lib/inline";

/** Places further than this from you in other blocks' guides aren't "around you". */
export const NEARBY_M = 250;

export type NearPlace = { place: GuidePlace; d: number | null };

/**
 * Every place around you, nearest first: all of the current block's places (the story names only some of them) and
 * those of the other blocks the phone has guides for that are within NEARBY_M. Same place in two guides: once.
 */
export function nearbyPlaces(fix: LatLng | null, current: TileGuide | undefined, others: TileGuide[]): NearPlace[] {
  const seen = new Set<string>();
  const out: NearPlace[] = [];
  const add = (p: GuidePlace, always: boolean) => {
    if (seen.has(p.id)) return;
    const d = fix ? distanceM(fix, p) : null;
    if (!always && (d == null || d > NEARBY_M)) return;
    seen.add(p.id);
    out.push({ place: p, d });
  };
  for (const p of current?.places ?? []) add(p, true);
  for (const g of others) if (g !== current) for (const p of g.places) add(p, false);
  return fix ? out.sort((a, b) => (a.d ?? 0) - (b.d ?? 0)) : out;
}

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

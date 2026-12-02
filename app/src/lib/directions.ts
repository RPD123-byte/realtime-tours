import { AppState } from "react-native";
import { bearing, distanceM, type Fix, type LatLng } from "../../shared/geo";
import { meanCourse, sector } from "../../shared/subject";
import type { GuidePlace, TileGuide } from "../../shared/types";
import type { LevelState } from "./level";
import { getCompassHeading } from "./location";

const AT_M = 10; // "You're right at …" (only with a precise fix)
const AT_ACC_M = 10;
const NEAR_M = 10; // past this an opening says how far, so "to your right" never stands for something down the street
const ANCHOR_M = 20; // a café/shop this close can open a story about a place farther away
const BRIDGE_FROM_M = 30; // only bridge when the notable place is at least this far
const ANCHOR_REPEAT_MS = 10 * 60 * 1000; // a café opens at most one story every 10 minutes
const HEADING_MEMORY_MS = 30_000;
// GPS course wobbles ±30° at walking pace, which would flip a cue between "to your left" and "behind you to the left",
// so it's averaged (circular mean) over the last few seconds of moving fixes.
const COURSE_WINDOW_MS = 8_000;

const COMPASS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"];

export const cap = (t: string) => t[0].toUpperCase() + t.slice(1);
/** Strip trailing punctuation/whitespace so "Nørreport St." doesn't end a sentence twice. */
export const saidName = (name: string) => name.replace(/[.\s]+$/, "");
const roundM = (d: number) => (d < 100 ? Math.round(d / 10) * 10 : Math.round(d / 50) * 50);
const compassPoint = (you: LatLng, place: LatLng) => COMPASS[Math.round(bearing(you, place) / 45) % 8];

let lastHeading: { h: number; t: number } | null = null;
let courses: { h: number; t: number }[] = [];
const usedAnchors = new Map<string, number>();

export function noteCourse(f: Fix) {
  const now = Date.now();
  courses = courses.filter((c) => now - c.t < COURSE_WINDOW_MS);
  if (f.heading != null && f.heading >= 0 && (f.speed ?? 0) >= 0.5) courses.push({ h: f.heading, t: now });
}

export function forgetHeading() {
  courses = [];
  lastHeading = null;
}

function smoothedCourse(): number | null {
  const now = Date.now();
  return meanCourse(courses.filter((c) => now - c.t < COURSE_WINDOW_MS).map((c) => c.h));
}

/**
 * Which way you're facing. Looking at the screen: compass. Phone in a pocket: smoothed GPS course.
 * Neither: the last direction seen in the past 30 s, so brief gaps don't fall back to compass points.
 */
export function headingNow(): number | null {
  const course = smoothedCourse();
  const compass = getCompassHeading();
  const looking = AppState?.currentState === "active";
  const h = compass != null && (looking || course == null) ? compass : course ?? compass;
  if (h != null) {
    lastHeading = { h, t: Date.now() };
    return h;
  }
  return lastHeading && Date.now() - lastHeading.t < HEADING_MEMORY_MS ? lastHeading.h : null;
}

/** "to your right", "ahead of you", "to the north" … */
export function relativeDirection(you: LatLng, place: LatLng): string {
  const b = bearing(you, place);
  const h = headingNow();
  if (h == null) return `to the ${COMPASS[Math.round(b / 45) % 8]}`;
  return sector(b - h);
}

/** "ahead to your right, to the northeast" (or just "to the northeast" when we don't know which way you face). */
function whereIs(you: LatLng, place: LatLng): string {
  const rel = relativeDirection(you, place);
  return rel.startsWith("to the ") ? rel : `${rel}, to the ${compassPoint(you, place)}`;
}

export function directionPhrase(
  you: Fix | LatLng,
  place: { lat: number; lng: number; name: string },
  level: LevelState,
): string {
  const d = distanceM(you, place);
  if (level.level !== "street") return ""; // indoors: the story starts without directions
  const acc = (you as Fix).acc;
  if (d <= AT_M && acc != null && acc <= AT_ACC_M) return `You're right at ${saidName(place.name)}.`;
  if (d <= NEAR_M) return `${cap(relativeDirection(you, place))} is ${saidName(place.name)}.`;
  return `About ${roundM(d)} metres ${whereIs(you, place)}, is ${saidName(place.name)}.`.replace(
    /^(About \d+ metres to the \w+),/,
    "$1",
  );
}

/** Visible café/shop/bar next to you that isn't worth a story itself: the hook that leads to the notable place. */
function anchorFor(
  you: Fix,
  target: { lat: number; lng: number; name: string },
  guide: TileGuide | undefined,
  isNarratable: (p: GuidePlace) => boolean,
) {
  if (!guide || you.acc == null || you.acc > 15) return undefined;
  return guide.places
    .filter(
      (p) =>
        (p.icon === "food" || p.icon === "coffee" || p.icon === "bar" || p.icon === "shop") &&
        !isNarratable(p) &&
        p.name !== target.name &&
        Date.now() - (usedAnchors.get(p.name) ?? 0) > ANCHOR_REPEAT_MS,
    )
    .map((p) => ({ p, d: distanceM(you, p) }))
    .filter((x) => x.d <= ANCHOR_M)
    .sort((a, b) => a.d - b.d)[0]?.p;
}

/** Opening line for a story: "To your right is Café Norden. Close by, about 60 metres ahead to your left, is the Round Tower." */
export function openingFor(
  you: Fix,
  place: { lat: number; lng: number; name: string },
  level: LevelState,
  guide: TileGuide | undefined,
  isNarratable: (p: GuidePlace) => boolean,
): string {
  if (level.level !== "street") return directionPhrase(you, place, level);
  const d = distanceM(you, place);
  const anchor = d >= BRIDGE_FROM_M ? anchorFor(you, place, guide, isNarratable) : undefined;
  if (!anchor) return directionPhrase(you, place, level);
  usedAnchors.set(anchor.name, Date.now());
  return `${cap(relativeDirection(you, anchor))} is ${saidName(anchor.name)}. Close by, about ${roundM(d)} metres ${whereIs(you, place)}, is ${saidName(place.name)}.`;
}

/** Tall things nearby are easiest to find by looking up. */
export function lookUpPhrase(
  you: LatLng,
  place: { lat: number; lng: number; height_m?: number },
  level: LevelState,
): string {
  const h = place.height_m;
  if (level.level !== "street") return "";
  if (!h || h < 15 || distanceM(you, place) > 150) return "";
  return ` Look up: it rises about ${h < 100 ? Math.round(h) : Math.round(h / 10) * 10} metres.`;
}

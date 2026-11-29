import { expect, test } from "bun:test";
import { buildTimeline, elapsed, estimateSeconds, locate, minutesLeft, progressOf, remainingS, stepSentence } from "../src/lib/timeline";
import { distanceLabel, inlinePlaces, nearbyPlaces } from "../src/reader/nearby";

const parts = ["One two three four. Five six seven eight.", "Nine ten. Eleven twelve thirteen fourteen fifteen."];
const real = new Map([["One two three four.", 2], ["Five six seven eight.", 3]]);
const tl = buildTimeline(parts, (t) => real.get(t));

test("real durations are used where the audio is known, an estimate elsewhere", () => {
  expect(tl.parts[0].sentences.map((s) => s.dur)).toEqual([2, 3]);
  expect(tl.parts[1].sentences[0].dur).toBeCloseTo(estimateSeconds("Nine ten."));
  expect(tl.total).toBeCloseTo(5 + estimateSeconds("Nine ten.") + estimateSeconds("Eleven twelve thirteen fourteen fifteen."));
});

test("progress, time left and the rate", () => {
  expect(elapsed(tl, { part: 0, sentence: 1, frac: 0.5 })).toBeCloseTo(3.5);
  expect(progressOf(tl, { part: 0, sentence: 0, frac: 0 })).toBe(0);
  expect(remainingS(tl, { part: 0, sentence: 0, frac: 0 }, 2)).toBeCloseTo(tl.total / 2);
  expect(minutesLeft(10)).toBe("1 min");
  expect(minutesLeft(300)).toBe("5 min");
});

test("a drag lands on the sentence playing at that point, across parts", () => {
  expect(locate(tl, 0)).toMatchObject({ part: 0, sentence: 0 });
  expect(locate(tl, 2.5 / tl.total)).toMatchObject({ part: 0, sentence: 1 });
  expect(locate(tl, 1)).toMatchObject({ part: 1, sentence: 1 });
  expect(locate(tl, 5.1 / tl.total)).toMatchObject({ part: 1, sentence: 0 });
  expect(stepSentence(tl, { part: 0, sentence: 1, frac: 0 }, 1)).toEqual({ part: 1, sentence: 0, frac: 0 });
  expect(stepSentence(tl, { part: 0, sentence: 0, frac: 0 }, -1)).toEqual({ part: 0, sentence: 0, frac: 0 });
});

const place = (id, name, lat, lng) => ({ id, name, lat, lng, category: "Museum", icon: "museum", tags: [], one_liner: "", description: "", images: [], sources: [], importance: 3 });
test("places around you: every place on the block, nearby ones from other blocks, nearest first", () => {
  const here = { lat: 55.68, lng: 12.57 };
  const a = place("apple:AAAAAA", "Round Tower", 55.6802, 12.57), b = place("apple:BBBBBB", "Far Café", 55.69, 12.57);
  const c = place("apple:CCCCCC", "Next Door Shop", 55.6801, 12.5701), d = place("apple:DDDDDD", "Too Far Hall", 55.7, 12.6);
  const cur = { tile_id: "x", places: [a, b] }, other = { tile_id: "y", places: [c, d, a] };
  const list = nearbyPlaces(here, cur, [cur, other]);
  expect(list.map((x) => x.place.name)).toEqual(["Next Door Shop", "Round Tower", "Far Café"]); // Far Café is on this block
  expect(distanceLabel(list[1].d)).toBe("20 m");
  expect(distanceLabel(1234)).toBe("1.2 km");
});

test("a street view goes after each place's first mention in the story, once", () => {
  const a = place("apple:AAAAAA", "Round Tower", 0, 0);
  const at = inlinePlaces(["Look up at the Round Tower now.", "The Round Tower again."], [a]);
  expect(at[0]).toEqual([{ at: "Look up at the Round Tower".length, place: a }]);
  expect(at[1]).toEqual([]);
});

test("one street view per building: a place within 15 m of one already pictured keeps its name but gets no picture", () => {
  const a = place("apple:AAAAAA", "Anve Holding", 55.68, 12.57);
  const b = place("apple:BBBBBB", "Gradus Consult", 55.68005, 12.57005); // same address, ~6 m away
  const c = place("apple:CCCCCC", "Round Tower", 55.6803, 12.57); // ~33 m away: its own picture
  const at = inlinePlaces(["Anve Holding and Gradus Consult share a door.", "Gradus Consult again, then the Round Tower."], [a, b, c]);
  expect(at[0]).toEqual([{ at: "Anve Holding".length, place: a }]);
  expect(at[1]).toEqual([{ at: "Gradus Consult again, then the Round Tower".length, place: c }]);
  // across parts too: the second building named in a later part is still skipped
  const later = inlinePlaces(["Anve Holding.", "Then Gradus Consult."], [a, b]);
  expect(later.map((x) => x.map((v) => v.place.id))).toEqual([["apple:AAAAAA"], []]);
});

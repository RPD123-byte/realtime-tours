import { describe, expect, test } from 'bun:test';
import { findMentions, inlineDirection, partSubjects } from '../src/lib/inline';
import { cueDirection, directionTo, meanCourse, measure, Relevance } from '../shared/subject';
import { bearing, distanceM, offset } from '../shared/geo';
import luzern from './fixtures/luzern-walk.json';
import heldOut from './fixtures/held-out-outlines.json';

// Replay harness for "when does a story part stop being relevant" and "where is it from you".
// 1) The recorded Luzern walk (24 Nov 2026) as a regression case.
// 2) Real OpenStreetMap outlines from places never used to choose a threshold (Manhattan, Paris, Copenhagen).
// 3) Synthetic movement and GPS cases: jitter while standing, poor fixes, U-turns, gaps, a block used as a subject.

/** Feeds a track to a fresh tracker; returns the index of the fix that ended the part, or -1. */
function replay(subjects, track) {
  const r = new Relevance(subjects);
  return track.findIndex((f) => r.update(f));
}
/** Deterministic pseudo-random jitter, so failures reproduce. */
function rng(seed) { let x = seed; return () => ((x = (x * 1103515245 + 12345) % 2 ** 31) / 2 ** 31) - 0.5; }
/** A walk: `seconds` fixes, one per second, from `from` along `heading` at `speed`, with GPS noise of about `noise` m. */
function walk(from, heading, { seconds, speed = 1.3, acc = 5, noise = 3, seed = 1 } = {}) {
  const r = rng(seed);
  return Array.from({ length: seconds }, (_, t) => {
    const p = offset(from, heading, speed * t);
    return { ...offset(offset(p, 0, r() * 2 * noise), 90, r() * 2 * noise), acc, heading, speed, t };
  });
}
const metresWalked = (track, i) => distanceM(track[0], track[i]);

describe('recorded walk: Luzern, KKL to the station', () => {
  const block = (id) => {
    const b = luzern.blocks[id];
    const byId = new Map(b.places.map((p) => [p.id, p]));
    return { parts: b.parts.map((p) => ({ text: p.text, place: byId.get(p.place_id) })), spots: b.places };
  };
  const at = (t) => luzern.fixes.find((f) => f.t >= t);
  const from = (t) => luzern.fixes.filter((f) => f.t >= t);

  test('KKL is "behind you" at both fixes that used to say "around the block"', () => {
    const kkl = block('3152:26188').spots.filter((s) => s.name === 'KKL Luzern');
    expect(kkl[0].footprint).toBeDefined(); // matched to its OSM outline, which is nearer than its pin
    for (const t of ['13:03:09', '13:03:25']) {
      const f = at(t);
      expect(measure(f, kkl[0]).d).toBeLessThan(distanceM(f, kkl[0]));
      expect(inlineDirection(f, kkl, f.heading)).toMatch(/^about \d0 metres behind you$/); // a bearing with its distance
    }
  });

  test('live KKL cues along the walk: behind you heading north, then on your left and behind you to the left heading west', () => {
    const kkl = block('3152:26188').spots.filter((s) => s.name === 'KKL Luzern');
    // the narrator's walking direction: mean GPS course of moving fixes in the last 8 s
    const secs = (t) => t.split(':').reduce((a, x) => a * 60 + +x, 0);
    const cueAt = (f) => {
      const recent = luzern.fixes.filter((g) => g.speed >= 0.5 && g.heading != null && secs(g.t) <= secs(f.t) && secs(f.t) - secs(g.t) < 8);
      return inlineDirection(f, kkl, meanCourse(recent.map((g) => g.heading)));
    };
    const window = (a, b) => [...new Set(luzern.fixes.filter((f) => f.t >= a && f.t < b).map(cueAt).filter(Boolean).map(cueDirection))];
    expect(window('13:03:10', '13:04:00')).toEqual(['behind you']); // walking north from the KKL plaza
    // walking west along its north side: KKL stays on the left, then falls behind to the left; never ahead or right
    const west = window('13:05:30', '13:08:00');
    expect(west.length).toBeGreaterThan(1);
    // stopped for a moment: no walking direction, so a compass point; 13:06:33 has one 231° course after the stop, which
    // puts KKL ahead to the left. Always the left side or behind, never ahead or to the right.
    for (const c of west) expect(c).toMatch(/^(about \d+ metres )?(to your left|ahead to your left|behind you to the left|behind you|to the south|to the southeast)$/);
    expect(west.some((c) => c.includes('behind you to the left'))).toBe(true);
  });

  test('no direction said on this walk is "around the block"', () => {
    for (const id of Object.keys(luzern.blocks)) {
      const { parts, spots } = block(id);
      for (const f of luzern.fixes) for (const p of parts)
        for (const m of findMentions(p.text, spots)) expect(inlineDirection(f, m.places, f.heading)).not.toContain('around the block');
    }
  });

  test('the KKL parts end after walking west away from its walls, before the station is reached', () => {
    const { parts, spots } = block('3152:26188');
    for (const [i, t] of [[1, '13:05:37'], [2, '13:06:04'], [3, '13:06:29']]) {
      const track = from(t);
      const end = replay(partSubjects(parts, i, spots, null, track[0]), track);
      expect(end).toBeGreaterThan(0);
      expect(track[end].t < '13:08:00').toBe(true);
    }
  });

  test('the station parts keep going while the walk stays alongside the station (about 90 m off, never past its west end)', () => {
    const { parts, spots } = block('3151:26188');
    const hall = spots.find((s) => s.name === 'Markthalle Luzern');
    for (const [i, t] of [[0, '13:06:48'], [1, '13:07:10'], [3, '13:08:04'], [5, '13:09:03']]) {
      const track = from(t);
      expect(replay(partSubjects(parts, i, spots, null, track[0]), track)).toBe(-1);
    }
    // the log ends before the walk passes the station: every recorded fix is still 85–100 m from its outline
    for (const f of from('13:06:45')) expect(measure(f, hall).d).toBeGreaterThan(85);
  });

  test('continuing the same walk past the station ends its story about 100 m beyond its west end', () => {
    const { parts, spots } = block('3151:26188');
    const last = luzern.fixes.at(-1);
    const track = [...from('13:08:34'), ...walk(last, 265, { seconds: 200, acc: 4, seed: 7 })];
    const end = replay(partSubjects(parts, 4, spots, null, track[0]), track);
    expect(end).toBeGreaterThan(0);
    const westEnd = Math.min(...spots.find((s) => s.name === 'Markthalle Luzern').footprint.map((q) => q.lng));
    const beyond = distanceM({ lat: track[end].lat, lng: westEnd }, track[end]);
    expect(track[end].lng).toBeLessThan(westEnd);
    expect(beyond).toBeLessThan(120); // its shops' pins sit under the station's far corner, so they are left last
  });
});

describe('held-out real outlines (thresholds were not chosen with these)', () => {
  const { flatiron, garnier, torvehallerne } = heldOut.places;
  const pinOnly = (p) => ({ ...p, footprint: undefined });
  const tip = (p, dir) => p.footprint.reduce((a, b) => (dir(b) > dir(a) ? b : a));

  test('Flatiron: walking north along it keeps the part; it ends within ~90 m past the north tip', () => {
    const north = tip(flatiron, (q) => q.lat);
    const start = offset(tip(flatiron, (q) => -q.lat), 270, 15);
    const track = walk(start, bearing(start, offset(north, 270, 15)), { seconds: 250, seed: 3 });
    const end = replay([flatiron], track);
    expect(end).toBeGreaterThan(0);
    const along = distanceM(track[0], offset(north, 270, 15));
    expect(metresWalked(track, end)).toBeGreaterThan(along);
    expect(metresWalked(track, end) - along).toBeLessThan(90);
  });

  test('Palais Garnier: a large building whose pin is far from the façade is not left while you walk along it', () => {
    const west = Math.min(...garnier.footprint.map((q) => q.lng));
    const start = offset({ lat: 48.8716, lng: west }, 270, 12); // on the pavement west of the south half
    const track = walk(start, 0, { seconds: 100, speed: 1.2, seed: 5 });
    expect(replay([garnier], track)).toBe(-1);
    // with only the pin, the façade path is ~70–90 m from it: still within the pin's wider leave distance
    expect(replay([pinOnly(garnier)], track)).toBe(-1);
    // the outline also gives the nearer, truer distance for directions
    expect(cueDirection(directionTo({ ...start, acc: 5 }, [garnier], 0))).toMatch(/^(ahead )?to your right$/);
  });

  test('Torvehallerne: crossing the street and walking away ends it; walking back before then does not', () => {
    const start = offset(torvehallerne, 300, 25);
    const away = walk(start, 300, { seconds: 120, seed: 11 });
    const end = replay([torvehallerne], away);
    expect(end).toBeGreaterThan(0);
    expect(measure(away[end], torvehallerne).d).toBeGreaterThan(60);
    const back = [...walk(start, 300, { seconds: 30, seed: 12 }), ...walk(offset(start, 300, 30), 120, { seconds: 80, seed: 13 })];
    expect(replay([torvehallerne], back)).toBe(-1);
  });
});

describe('movement and GPS cases', () => {
  const here = { lat: 40.4168, lng: -3.7038 }; // Madrid, not used elsewhere
  const subject = { name: 'Somewhere', lat: here.lat, lng: here.lng };

  test('standing 80 m from a pin for five minutes with 15 m of jitter never ends it', () => {
    const track = walk(offset(here, 45, 80), 0, { seconds: 300, speed: 0, noise: 15, acc: 15, seed: 21 });
    expect(replay([subject], track)).toBe(-1);
  });

  test('poor fixes never end a part; it ends once fixes are precise again', () => {
    const track = walk(here, 90, { seconds: 200, acc: 40, seed: 22 });
    expect(replay([subject], track)).toBe(-1);
    const precise = track.map((f, i) => (i > 150 ? { ...f, acc: 5 } : f));
    const end = replay([subject], precise); // a fresh baseline from the first precise fix, then 15 m more away
    expect(end).toBeGreaterThan(151);
    expect(end).toBeLessThan(151 + 20);
  });

  test('one precise fix far away (a GPS jump) is not enough; two in a row are', () => {
    const near = walk(here, 90, { seconds: 20, seed: 23 });
    const jump = { ...offset(here, 90, 400), acc: 5 };
    expect(replay([subject], [...near, jump, ...near.slice(-3)])).toBe(-1);
    expect(replay([subject], [...near, jump, jump])).toBe(near.length + 1);
  });

  test('a part about a street block ends just across its street, not 60 m later', () => {
    const block = [offset(here, 0, 0), offset(here, 90, 100), offset(offset(here, 90, 100), 0, 80), offset(here, 0, 80)];
    const parts = [{ text: 'This block was a convent until 1836.' }];
    const subjects = partSubjects(parts, 0, [], { name: 'A block', polygon: block }, here);
    const start = offset(offset(here, 90, 50), 0, 40); // the middle of the block
    const end = replay(subjects, walk(start, 180, { seconds: 120, seed: 24 }));
    const walked = 1.3 * end;
    expect(walked).toBeGreaterThan(40 + 20);
    expect(walked).toBeLessThan(40 + 20 + 25);
  });

  test('on a grid cell with nothing named, a part ends about 110 m from where it started', () => {
    const parts = [{ text: 'The square was paved in 1902.' }];
    const subjects = partSubjects(parts, 0, [], null, here);
    const end = replay(subjects, walk(here, 200, { seconds: 200, seed: 25 }));
    expect(1.3 * end).toBeGreaterThan(110);
    expect(1.3 * end).toBeLessThan(135);
  });

  test('a part naming several places continues while any of them is near', () => {
    const a = { name: 'Left', ...offset(here, 270, 30) }, b = { name: 'Right', ...offset(here, 90, 200) };
    const track = walk(here, 90, { seconds: 150, seed: 26 }); // away from Left, towards Right
    expect(replay([a, b], track)).toBe(-1);
  });
});

describe('directions are conservative', () => {
  const you = { lat: 35.6595, lng: 139.7005, acc: 5 }; // Tokyo
  const at = (h, m, extra = {}) => ({ name: 'P', ...offset(you, h, m), ...extra });

  test('never "around the block", whatever the distance or bearing', () => {
    for (let h = 0; h < 360; h += 15) for (const m of [20, 45, 70, 100, 150, 250])
      for (const heading of [null, 0, 137]) expect(directionTo(you, [at(h, m)], heading)).not.toContain('around');
  });

  test('a fix less precise than the distance says nothing rather than pick a side', () => {
    expect(directionTo({ ...you, acc: 40 }, [at(90, 30)], 0)).toBe('');
    expect(directionTo({ ...you, acc: 40 }, [at(90, 5)], 0)).toBe('');
  });

  test('without a heading, a compass point; up close, right here / right beside you', () => {
    expect(directionTo(you, [at(0, 30)], null)).toBe('about 30 metres to the north');
    expect(directionTo(you, [at(0, 10)], null)).toBe('right here');
    const wall = [offset(you, 90, 5), offset(offset(you, 90, 5), 0, 30), offset(offset(you, 90, 40), 0, 30), offset(you, 90, 40)].map(({ lat, lng }) => ({ lat, lng }));
    expect(directionTo(you, [at(90, 25, { footprint: wall })], 0)).toBe('right beside you');
  });
});

test('every subject keeps the distance it had when the part started, even while an earlier one is still near', () => {
  const here = { lat: -33.8688, lng: 151.2093 }; // Sydney
  const a = { name: 'A', ...here }, b = { name: 'B', ...offset(here, 0, 10) };
  const r = new Relevance([a, b]);
  r.update({ ...here, acc: 5 });
  // walking straight away: both are left at about the same time, not when B's baseline is finally taken
  const track = walk(here, 180, { seconds: 200, noise: 0, seed: 31 }).slice(1);
  const end = track.findIndex((f) => r.update(f));
  expect(1.3 * (end + 1)).toBeLessThan(110 + 5 + 10);
});

import { expect, test } from 'bun:test';
import { findMentions, HANDOFF_PHRASES, inlineDirection, lastSentenceEnd, routeSentence, splitAt, withDirection, withHandoffPhrase } from '../src/lib/inline';
import { offset } from '../shared/geo';
import { cueDirection } from '../shared/subject';

const you = { lat: 55.6813, lng: 12.5759 };
const at = (name, heading, m) => ({ name, ...offset(you, heading, m) });

test('names are matched longest first, whole words only, first mention only, and never as a possessive', () => {
  const places = [at('Round Tower', 90, 50), at('Round Tower Café', 0, 30), at('Trinitatis', 180, 60), at('Bo', 0, 5)];
  const text = "The Round Tower Café sits below. The Round Tower's ramp is famous, and the Round Tower is old. Trinitatiskirke and Trinitatis share a loft. Bo.";
  const m = findMentions(text, places);
  expect(m.map((x) => x.name)).toEqual(['Round Tower Café', 'Round Tower', 'Trinitatis']);
  expect(text.slice(0, m[1].at).endsWith("and the Round Tower")).toBe(true); // skipped the possessive
});

test('a part is split after each name and the direction goes between the name and what follows', () => {
  const text = 'Look at Torvehallerne, where the stalls open early. Then Kultorvet.';
  const m = findMentions(text, [at('Torvehallerne', 90, 40), at('Kultorvet', 0, 100)]);
  const pieces = splitAt(text, m);
  expect(pieces).toEqual(['Look at Torvehallerne', ', where the stalls open early. Then Kultorvet', '.']);
  expect(pieces[0] + withDirection(pieces[1], 'to your right') + withDirection(pieces[2], 'about 100 metres ahead'))
    .toBe('Look at Torvehallerne, to your right, where the stalls open early. Then Kultorvet, about 100 metres ahead.');
  expect(withDirection(' is old.', 'ahead of you')).toBe(', ahead of you, is old.');
});

test('directions from where you face: right here, ahead, to your right, behind you, never around the block', () => {
  expect(inlineDirection(you, [at('A', 0, 10)], 0)).toBe('right here');
  expect(inlineDirection(you, [at('A', 5, 40)], 0)).toBe('about 40 metres ahead');
  expect(inlineDirection(you, [at('A', 95, 40)], 0)).toBe('about 40 metres to your right');
  expect(inlineDirection(you, [at('A', 180, 30)], 0)).toBe('about 30 metres behind you');
  // a place behind you is behind you, however far: distance alone never proves a block is in the way
  expect(inlineDirection(you, [at('A', 180, 60)], 0)).toBe('about 60 metres behind you');
  expect(inlineDirection(you, [at('A', 90, 110)], 0)).toBe('about 100 metres to your right');
  expect(inlineDirection(you, [at('A', 90, 300)], 0)).toBe(''); // a pin this far: too unreliable to point at
  expect(inlineDirection(you, [at('A', 90, 300), at('A', 270, 40)], 0)).toBe('about 40 metres to your left'); // same name twice: the nearer one
});

// The general case behind a reported cue ("to your right" for a restaurant ~70 m away behind a hotel): past 10 m the
// distance is said, and a known outline across the straight line is named. Synthetic geometry, no real place.
test('past 10 m a cue says how far, and says when a known building stands in between; it never claims you can see it', () => {
  const square = (c, half) => [offset(offset(c, 0, half), 90, half), offset(offset(c, 0, half), 270, half), offset(offset(c, 180, half), 270, half), offset(offset(c, 180, half), 90, half)];
  const wallAt = (m) => ({ name: 'Shop', ...offset(you, 90, m + 5), footprint: square(offset(you, 90, m + 5), 5) }); // nearest wall m away
  expect(inlineDirection(you, [wallAt(9)], 0)).toBe('to your right'); // within 10 m: no distance needed
  expect(inlineDirection(you, [wallAt(14)], 0)).toBe('about 10 metres to your right');
  expect(inlineDirection(you, [at('A', 90, 12)], 0)).toBe('right here'); // a pin this close can't say more
  const target = at('Brasserie', 90, 70);
  const hotel = square(offset(you, 90, 35), 15);
  expect(inlineDirection(you, [target], 0, [hotel])).toBe('about 70 metres to your right, past the buildings in between');
  expect(inlineDirection(you, [target], 0, [hotel.flatMap((q) => [q.lat, q.lng])])).toBe('about 70 metres to your right, past the buildings in between'); // as the guide sends it
  // an outline off to one side, or none known: no claim either way
  expect(inlineDirection(you, [target], 0, [square(offset(you, 0, 35), 15)])).toBe('about 70 metres to your right');
  expect(inlineDirection(you, [target], 0, [])).toBe('about 70 metres to your right');
  // a restaurant whose pin is inside the hotel is in it, not past it; nor is the building you stand in, or its own
  expect(inlineDirection(you, [target], 0, [square(offset(you, 90, 60), 15)])).toBe('about 70 metres to your right');
  expect(inlineDirection(you, [target], 0, [square(you, 5)])).toBe('about 70 metres to your right');
  const own = { ...offset(you, 90, 70), name: 'Hall', footprint: square(offset(you, 90, 70), 10) }; // wall 60 m away
  expect(inlineDirection(you, [own], 0, [own.footprint])).toBe('about 60 metres to your right');
  // the side of a cue ignores its distance and what is in between, so a later mention isn't "fresh" for those alone
  expect(cueDirection('about 70 metres to your right, past the buildings in between')).toBe('to your right');
  expect(cueDirection('about 30 metres ahead')).toBe('ahead of you');
});

test('a walking route becomes a turn from where you face, then the next turn', () => {
  const p1 = offset(you, 90, 250), p2 = offset(p1, 0, 80);
  const step = (from, to, m) => ({ lat: to.lat, lng: to.lng, distance_m: m, ...(() => { const t = offset(from, from === you ? 90 : 0, 25); return { toward_lat: t.lat, toward_lng: t.lng }; })() });
  const steps = [step(you, p1, 250), step(p1, p2, 80)];
  expect(routeSentence('Kultorvet', steps, you, 0)).toBe('To get to Kultorvet, turn to your right and walk about 1 block, then turn left and walk about 80 metres.');
  expect(routeSentence('Kultorvet', steps, you, 90)).toBe('To get to Kultorvet, go straight and walk about 1 block, then turn left and walk about 80 metres.');
  expect(routeSentence('Kultorvet', steps, you, 270)).toBe('To get to Kultorvet, turn around and walk about 1 block, then turn left and walk about 80 metres.');
});

test('a place named like an ordinary word only matches with its capitals, and not at the start of a sentence', () => {
  const places = [at('First', 90, 30), at('Bæst', 0, 40)];
  expect(findMentions('The first fire came in 1728. First came the smoke. Pizza at Bæst, then First for shoes.', places).map((m) => m.name))
    .toEqual(['Bæst', 'First']);
  expect(findMentions('Bæst opened in 2014.', places)).toEqual([]); // one-word name opening the part
  expect(findMentions('the Round Tower is old', [at('The Round Tower', 0, 30)]).map((m) => m.name)).toEqual(['the Round Tower']);
});

test('a sentence ends at its full stop, question mark or ellipsis, closing quotes included, not inside a number', () => {
  expect(lastSentenceEnd('For a meal, Amber India')).toBe(0);
  expect(lastSentenceEnd('It opened in 1958. For a meal, Amber India')).toBe(18);
  expect(lastSentenceEnd('He said "go." Then 1.5 km.')).toBe(26);
  expect(lastSentenceEnd('One. Two? Three', 5)).toBe(9);
});

test('the handoff sentence is said in one of twenty ways, each naming the place', () => {
  const P = 'There will be more action at ';
  expect(HANDOFF_PHRASES.length).toBe(20);
  expect(new Set(HANDOFF_PHRASES).size).toBe(20);
  HANDOFF_PHRASES.forEach((p) => expect(p).toContain('{x}'));
  const body = 'A quiet block. There will be more action at The Round Tower.';
  expect(withHandoffPhrase(body, P, 0)).toBe('A quiet block. You should check out the Round Tower next.');
  expect(withHandoffPhrase(body, P, 1)).toBe('A quiet block. The Round Tower has much more to learn about.');
  expect(withHandoffPhrase('No handoff here.', P, 3)).toBe('No handoff here.');
});

test('a direction cue is its own sentence after the one naming the place; the banked set covers all eight sides', async () => {
  const { cueSentence, withCues, BANKED_CUES, splitCues } = await import('../src/lib/inline');
  expect(cueSentence('behind you to the left')).toBe("That's behind you, to the left.");
  expect(cueSentence('about 60 metres behind you to the left, past the buildings in between')).toBe("That's about 60 metres behind you to the left, past the buildings in between.");
  expect(BANKED_CUES.length).toBe(17);
  expect(withCues(' was built in 1642. Its ramp', ["That's to your right."])).toEqual({ text: " was built in 1642. That's to your right. Its ramp", carried: [] });
  expect(withCues(' and the Clock Tower', ["That's to your right."])).toEqual({ text: ' and the Clock Tower', carried: ["That's to your right."] });
  const cues = new Set(["That's to your right."]);
  const parts = splitCues("It was built in 1642. That's to your right. Its ramp is wide.", cues);
  expect(parts).toEqual(['It was built in 1642. ', "That's to your right.", ' Its ramp is wide.']);
  expect(parts.join('')).toBe("It was built in 1642. That's to your right. Its ramp is wide.");
});

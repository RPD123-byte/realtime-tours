import { expect, test } from 'bun:test';
import { findMentions, HANDOFF_PHRASES, inlineDirection, lastSentenceEnd, routeSentence, splitAt, withDirection, withHandoffPhrase } from '../src/lib/inline';
import { offset } from '../shared/geo';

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
  expect(pieces[0] + withDirection(pieces[1], 'to your right') + withDirection(pieces[2], 'around the block'))
    .toBe('Look at Torvehallerne, to your right, where the stalls open early. Then Kultorvet, around the block.');
  expect(withDirection(' is old.', 'ahead of you')).toBe(', ahead of you, is old.');
});

test('directions from where you face: right here, ahead, to your right, behind you, around the block', () => {
  expect(inlineDirection(you, [at('A', 0, 10)], 0)).toBe('right here');
  expect(inlineDirection(you, [at('A', 5, 50)], 0)).toBe('ahead of you');
  expect(inlineDirection(you, [at('A', 95, 50)], 0)).toBe('to your right');
  expect(inlineDirection(you, [at('A', 180, 30)], 0)).toBe('behind you');
  expect(inlineDirection(you, [at('A', 180, 60)], 0)).toBe('around the block');
  expect(inlineDirection(you, [at('A', 90, 120)], 0)).toBe('around the block');
  expect(inlineDirection(you, [at('A', 90, 300), at('A', 270, 40)], 0)).toBe('to your left'); // same name twice: the nearer one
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

import { expect, test } from 'bun:test';
import { transcriptRuns } from '../src/lib/transcript';

const text = 'Gammeltorv was the market square. The fire of 1728 started two streets over, and by morning the Court House stood on the ashes.';

test('shows from the start of the sentence being spoken, spoken words first', () => {
  const at = text.indexOf('morning');
  const runs = transcriptRuns(text, at, []);
  expect(runs.map((r) => r.t).join('')).toBe('The fire of 1728 started two streets over, and by morning the Court House stood on the ashes.');
  expect(runs[0]).toEqual({ t: 'The fire of 1728 started two streets over, and by ', spoken: true, name: false });
  expect(runs[1].spoken).toBe(false);
});

test('place names are marked whole, longest first, and keep their spoken state', () => {
  const at = text.indexOf('stood');
  const runs = transcriptRuns(text, at, ['Court', 'Court House']);
  expect(runs.filter((r) => r.name).map((r) => r.t)).toEqual(['Court House']);
  expect(runs.find((r) => r.name).spoken).toBe(true);
});

test('at 0 shows the whole piece unspoken; names inside other words are not marked', () => {
  const runs = transcriptRuns('Torvehallerne is not Torv.', 0, ['Torv']);
  expect(runs).toEqual([
    { t: 'Torvehallerne is not ', spoken: false, name: false },
    { t: 'Torv', spoken: false, name: true },
    { t: '.', spoken: false, name: false },
  ]);
});

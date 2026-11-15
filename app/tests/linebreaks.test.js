import { expect, test } from 'bun:test';
import { lineEndSpaces, unmarkBreaks } from '../src/lib/linebreaks';

const full = 'Around you: Institute of Biomedical Science, Church';

test('finds the space a wrapped line ends on, whether or not the line text keeps it', () => {
  expect(lineEndSpaces(full, ['Around you: Institute of ', 'Biomedical Science, Church'])).toEqual([24]);
  expect(lineEndSpaces(full, ['Around you: Institute of', 'Biomedical Science, Church'])).toEqual([24]);
  expect(lineEndSpaces(full, [full])).toEqual([]);
});

test('a highlighted name loses the highlight only on the space where it wraps', () => {
  const name = 'Institute of Biomedical Science';
  expect(unmarkBreaks(name, 12, [24])).toEqual([
    { t: 'Institute of', hl: true },
    { t: ' ', hl: false },
    { t: 'Biomedical Science', hl: true },
  ]);
  expect(unmarkBreaks(name, 12, [])).toEqual([{ t: name, hl: true }]);
  expect(unmarkBreaks(name, 12, [5])).toEqual([{ t: name, hl: true }]); // a break outside the name
});

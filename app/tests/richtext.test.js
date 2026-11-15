import { expect, mock, test } from 'bun:test';
mock.module('react-native', () => ({ Image: () => null, Text: () => null }));
mock.module('../assets/icons', () => ({ ICON_FILES: {} }));
const { segment, stripIcons } = await import('../src/components/RichText');
const show = (segs) => segs.map((s) => ('icon' in s ? `[${s.phrase}:${s.icon}]` : s.text)).join('');

test('Claude markers work in any language; the icon travels after its word, and markers are stripped for speech', () => {
  const t = 'Bygget som [[church]] kirke for universitetets [[books]] studerende.';
  expect(show(segment(t))).toBe('Bygget som [kirke:church] for universitetets [studerende:books].');
  expect(stripIcons(t)).toBe('Bygget som kirke for universitetets studerende.');
});

test('a marker before a multi-word name keeps the whole name with its icon', () => {
  expect(show(segment('The best is the [[tower]] Round Tower, then lunch.'))).toBe('The best is the [Round Tower:tower], then lunch.');
});

test('English text without markers: one icon phrase per sentence, each icon once', () => {
  expect(show(segment('The church has a tower. Another church stands here. Barbara runs a café.')))
    .toBe('The [church:church] has a tower. Another church stands here. Barbara runs a [café:coffee].');
});

test('icons never land inside hyphenated words', () => {
  expect(segment('A 17th-century building.').some((s) => 'icon' in s)).toBe(false);
  expect(show(segment('Built in the 17th century.'))).toBe('Built in the 17th [century:scroll].');
});

test('named places get their icon even when Claude marked only some of them', () => {
  const places = [{ name: 'The Round Tower', icon: 'tower' }, { name: 'Trinity Church', icon: 'church' },
    { name: 'Nina Bangs Plads', icon: 'square' }, { name: 'Rundetårns Antik', icon: 'pin' }];
  const t = 'The best of this block is the [[tower]] Round Tower, its neighbour Trinity Church, and the quiet pocket square of Nina Bangs Plads.';
  expect(show(segment(t, 3, places))).toBe('The best of this block is the [Round Tower:tower], its neighbour [Trinity Church:church], and the quiet pocket square of [Nina Bangs Plads:fountain].');
  expect(show(segment(t, 2, places))).toBe('The best of this block is the [Round Tower:tower], its neighbour [Trinity Church:church], and the quiet pocket square of Nina Bangs Plads.');
});

test('without markers, a whole place name beats a trigger word inside it', () => {
  const places = [{ name: 'Trinity Church', icon: 'church' }, { name: 'The Round Tower', icon: 'tower' }];
  expect(show(segment('Around you: Trinity Church, The Round Tower and a café.', 3, places)))
    .toBe('Around you: [Trinity Church:church], The [Round Tower:tower] and a [café:coffee].');
});

test('wrapped markers put the icon on exactly the words they wrap, and strip back to the plain sentence', () => {
  const t = 'This corner is best for a [[coffee:coffee stop]] at Cafe Maya, then the [[books:library]].';
  expect(show(segment(t))).toBe('This corner is best for a [coffee stop:coffee] at Cafe Maya, then the [library:books].');
  expect(stripIcons(t)).toBe('This corner is best for a coffee stop at Cafe Maya, then the library.');
  expect(show(segment('An [[nonsense:odd]] word.'))).toBe('An odd word.'); // unknown icon: the words stay, no icon
});

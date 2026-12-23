import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  allHave,
  applySceneOps,
  blankScene,
  decodeItem,
  fitText,
  pageSvg,
  parseMarks,
  roughMeasure,
  sceneText,
  spliceRuns,
  styleRuns,
  textHeight,
  toMarks,
  wrapText,
  type TextItem,
} from './index.js';

const item = (text: string, extra: object = {}) =>
  decodeItem({
    id: 't',
    type: 'text',
    text,
    x: 0,
    y: 0,
    width: 300,
    height: 40,
    size: 20,
    ...extra,
  }) as TextItem;

test('runs are bounded, ordered and never overlap', () => {
  const { runs } = item('abcdefgh', {
    runs: [
      { start: 4, end: 99, italic: true },
      { start: -3, end: 6, bold: true, color: 'url(x)', link: 'javascript:alert(1)' },
      { start: 2, end: 2, bold: true },
      { start: 'a', end: 3 },
      null,
    ],
  });
  assert.deepEqual(runs, [
    { start: 0, end: 4, bold: true },
    { start: 4, end: 6, bold: true, italic: true },
    { start: 6, end: 8, italic: true },
  ]);
  const many = item('x'.repeat(1000), {
    runs: Array.from({ length: 1000 }, (_, i) => ({ start: i, end: i + 1, size: 10 + (i % 2) })),
  });
  assert.equal(many.runs!.length, 200);
  assert.equal(item('abc', { runs: 'no' }).runs, undefined);
});

test('runs follow the words as they are typed', () => {
  const runs = [{ start: 2, end: 5, bold: true }];
  assert.deepEqual(spliceRuns('ab cde', 'xxab cde', runs), [{ start: 4, end: 7, bold: true }]);
  assert.deepEqual(spliceRuns('abcdefg', 'abcdeZfg', runs), [{ start: 2, end: 6, bold: true }]);
  assert.deepEqual(spliceRuns('abcdefg', 'abZcdefg', runs), [{ start: 3, end: 6, bold: true }]);
  assert.deepEqual(spliceRuns('abcdefg', 'abfg', runs), []);
  assert.deepEqual(spliceRuns('abcdefg', 'abcdefg!', runs), runs);
});

test('a style is given to a stretch and taken away', () => {
  const bold = styleRuns([], 0, 4, { bold: true }, 8);
  const both = styleRuns(bold, 2, 6, { italic: true }, 8);
  assert.deepEqual(both, [
    { start: 0, end: 2, bold: true },
    { start: 2, end: 4, bold: true, italic: true },
    { start: 4, end: 6, italic: true },
  ]);
  assert.deepEqual(styleRuns(both, 0, 8, { bold: undefined }, 8), [
    { start: 2, end: 6, italic: true },
  ]);
  assert.equal(allHave(item('abcdefgh', { runs: bold }), 1, 3, 'bold'), true);
  assert.equal(allHave(item('abcdefgh', { runs: bold }), 1, 6, 'bold'), false);
});

test('the compact form is read and written back', () => {
  const { text, runs } = parseMarks(
    'A **bold** and *soft* [site](https://a.example) [big]{accent size=40}.',
  );
  assert.equal(text, 'A bold and soft site big.');
  assert.deepEqual(runs, [
    { start: 2, end: 6, bold: true },
    { start: 11, end: 15, italic: true },
    { start: 16, end: 20, link: 'https://a.example' },
    { start: 21, end: 24, color: 'accent', size: 40 },
  ]);
  assert.deepEqual(parseMarks(toMarks(text, runs)), { text, runs });
  for (const plain of ['2 * 3 * 4', 'a*b*c', '** not bold', '* a point', 'x[0] (y)'])
    assert.deepEqual(parseMarks(plain), { text: plain, runs: [] }, plain);
  assert.equal(parseMarks(toMarks('**as typed**')).text, '**as typed**');
  assert.deepEqual(parseMarks('[bad](javascript:1)'), { text: 'bad', runs: [] });
});

test('wrapping and height follow the styles', () => {
  const words = 'one two three four five six seven eight nine ten';
  const plain = item(words);
  const big = item(words, { runs: [{ start: 0, end: 7, size: 60 }] });
  assert.ok(textHeight(big, roughMeasure) > textHeight(plain, roughMeasure));
  const lines = wrapText(big, roughMeasure);
  assert.equal(lines[0]!.size, 60);
  assert.equal(lines.map((line) => line.text).join(' '), words);
  assert.ok(lines.every((line) => line.width <= 300));
  assert.equal(lines[0]!.spans[0]!.size, 60);
  const fitted = fitText(big, roughMeasure);
  assert.ok(fitted.runs![0]!.size! < 60);
});

test('pictures draw the parts, links only where they may be followed', () => {
  const linked = item('see here', {
    runs: [{ start: 4, end: 8, link: 'https://a.example/?q="', bold: true }],
  });
  const page = { ...blankScene('slides').pages[0]!, items: [linked] };
  const options = { theme: 'dark' as const, measure: roughMeasure };
  assert.ok(!pageSvg(page, options).includes('<a '));
  const svg = pageSvg(page, { ...options, links: true });
  assert.match(
    svg,
    /<a href="https:\/\/a\.example\/\?q=&#34;"><text [^>]*font-weight="bold">here<\/text>/,
  );
});

test('an agent writes styles and reads them back', () => {
  const made = applySceneOps(blankScene('slides'), [
    {
      op: 'layout',
      page: 1,
      layout: 'bullets',
      title: 'A *fine* plan',
      bullets: ['**First** step'],
    },
  ]).scene;
  const [title, list] = made.pages[0]!.items as TextItem[];
  assert.equal(title!.text, 'A fine plan');
  assert.deepEqual(list!.runs, [{ start: 0, end: 5, bold: true }]);
  assert.ok(sceneText(made, 'm').includes('**First** step'));
  const changed = applySceneOps(made, [
    { op: 'change', id: list!.id, set: { text: 'Then *this*' } },
    { op: 'change', id: title!.id, set: { italic: true } },
  ]).scene.pages[0]!.items as TextItem[];
  assert.deepEqual(changed[1]!.runs, [{ start: 5, end: 9, italic: true }]);
  assert.equal(changed[0]!.runs, undefined);
});

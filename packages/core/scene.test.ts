import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  addItems,
  align,
  applySceneOps,
  blankScene,
  bounds,
  changeItems,
  copyPage,
  decodeItem,
  decodeScene,
  extractSceneEdits,
  movePage,
  pageSvg,
  parseScene,
  removeItems,
  removePage,
  reorderItems,
  roughMeasure,
  sceneLimits,
  sceneText,
  snap,
  snapLines,
  stringifyScene,
  textHeight,
  wrapText,
  type Item,
  type TextItem,
} from './index.js';

const box = (id: string, x = 0, y = 0, width = 100, height = 50): Item =>
  decodeItem({ id, type: 'shape', shape: 'rect', x, y, width, height })!;
const withItems = (...items: Item[]) => addItems(blankScene('slides'), 'p1', items);
const order = (scene: ReturnType<typeof blankScene>) =>
  scene.pages[0]!.items.map(({ id }) => id).join('');
const words = (text: string, width = 200, size = 20) =>
  decodeItem({ id: 't', type: 'text', text, x: 0, y: 0, width, height: 40, size }) as TextItem;

test('the decoder refuses what is not a scene', () => {
  for (const value of [null, 3, [], {}, { version: 2, pages: [] }])
    assert.throws(() => decodeScene(value));
  assert.equal(decodeScene({ version: 1, pages: [] }).pages.length, 1);
});

test('the decoder drops broken items, bounds numbers and keeps ids apart', () => {
  const scene = decodeScene({
    version: 1,
    kind: 'canvas',
    theme: 'neon',
    extra: true,
    pages: [
      {
        id: 'a',
        width: 1e12,
        background: 'url(http://x)',
        items: [
          {
            id: 'i1',
            type: 'text',
            text: 'ok\u0000',
            x: 1e12,
            y: 0,
            width: -5,
            height: 10,
            color: 'red',
          },
          { id: 'i1', type: 'shape', shape: 'rect', x: 0, y: 0, width: 1, height: 1, fill: '#ABC' },
          { type: 'shape', shape: 'star', x: 0, y: 0, width: 1, height: 1 },
          { type: 'text', text: 'no place', x: NaN, y: 0, width: 1, height: 1 },
          { type: 'image', file: '../../etc', x: 0, y: 0, width: 1, height: 1 },
          'junk',
        ],
      },
      { id: 'a', items: 'no' },
    ],
  });
  const [first, second] = scene.pages;
  assert.equal(scene.theme, 'dark');
  assert.equal(first!.width, sceneLimits.side);
  assert.equal(first!.background, 'background');
  assert.equal(first!.items.length, 2);
  const [text, shape] = first!.items as [TextItem, Item & { fill: string }];
  assert.deepEqual([text.text, text.x, text.width, text.color], ['ok', sceneLimits.far, 1, 'ink']);
  assert.notEqual(shape.id, text.id);
  assert.equal(shape.fill, '#aabbcc');
  assert.notEqual(second!.id, 'a');
  assert.deepEqual(parseScene(stringifyScene(scene)), scene);
});

test('the decoder stops at its limits', () => {
  const items = Array.from({ length: 1500 }, () => ({
    type: 'text',
    text: 'x'.repeat(30_000),
    x: 0,
    y: 0,
    width: 1,
    height: 1,
  }));
  const scene = decodeScene({ version: 1, pages: Array.from({ length: 300 }, () => ({ items })) });
  assert.equal(scene.pages.length, sceneLimits.pages);
  assert.equal(scene.pages[0]!.items.length, sceneLimits.items);
  const all = scene.pages.flatMap((page) => page.items);
  assert.equal(all.length, sceneLimits.allItems);
  assert.equal(
    all.reduce((sum, i) => sum + (i as TextItem).text.length, 0),
    sceneLimits.allText,
  );
});

test('operations leave the scene they were given as it was', () => {
  const scene = withItems(box('a'), box('b'), box('c'));
  const kept = stringifyScene(scene);
  changeItems(scene, 'p1', new Map([['a', { x: 5 }]]));
  removeItems(scene, 'p1', new Set(['a']));
  reorderItems(scene, 'p1', new Set(['a']), 'front');
  copyPage(scene, 'p1');
  assert.equal(stringifyScene(scene), kept);
  assert.equal(removeItems(scene, 'p1', new Set(['z'])), scene);
});

test('change, remove and reorder', () => {
  const scene = withItems(box('a'), box('b'), box('c'), box('d'));
  assert.equal(
    changeItems(scene, 'p1', new Map([['b', { x: 7, width: -1 }]])).pages[0]!.items[1]!.x,
    7,
  );
  assert.equal(order(removeItems(scene, 'p1', new Set(['b', 'c']))), 'ad');
  assert.equal(order(reorderItems(scene, 'p1', new Set(['a', 'b']), 'front')), 'cdab');
  assert.equal(order(reorderItems(scene, 'p1', new Set(['c', 'd']), 'back')), 'cdab');
  assert.equal(order(reorderItems(scene, 'p1', new Set(['a', 'b']), 'forward')), 'cabd');
  assert.equal(order(reorderItems(scene, 'p1', new Set(['c', 'd']), 'backward')), 'acdb');
});

test('pages can be copied, moved and removed, one always stays', () => {
  const { scene, id } = copyPage(withItems(box('i1')), 'p1');
  assert.equal(scene.pages.length, 2);
  assert.notEqual(scene.pages[1]!.items[0]!.id, 'i1');
  assert.equal(movePage(scene, id, 0).pages[0]!.id, id);
  assert.equal(removePage(scene, id).pages.length, 1);
  assert.equal(removePage(blankScene('slides'), 'p1').pages.length, 1);
});

test('snapping finds edges and middles, alignment uses the rotated box', () => {
  const lines = snapLines([{ x: 300, y: 200, width: 100, height: 100 }], {
    x: 0,
    y: 0,
    width: 1000,
    height: 600,
  });
  assert.deepEqual(snap({ x: 296, y: 500, width: 40, height: 40 }, lines, 6), {
    dx: 4,
    dy: 0,
    x: 300,
  });
  assert.deepEqual(snap({ x: 481, y: 10, width: 40, height: 20 }, lines, 6), {
    dx: -1,
    dy: 0,
    x: 500,
  });
  const turned = { ...box('a', 100, 100, 100, 20), rotation: 90 };
  assert.deepEqual(bounds(turned), { x: 140, y: 60, width: 20.000000000000007, height: 100 });
  const moves = align([turned, box('b', 10, 0)], 'left', { x: 0, y: 0, width: 1, height: 1 });
  assert.equal(Math.round(moves.get('a')!.x!), -30);
  assert.equal(
    align([box('a', 5, 5)], 'center', { x: 0, y: 0, width: 1000, height: 600 }).get('a')!.x,
    450,
  );
  const spread = align([box('a', 0), box('b', 110), box('c', 500)], 'space-across', {
    x: 0,
    y: 0,
    width: 1,
    height: 1,
  });
  assert.equal(spread.get('b')!.x, 250);
});

test('text wraps inside its box, long words are cut', () => {
  const item = words('one two three four five six seven eight nine ten');
  const lines = wrapText(item, roughMeasure);
  assert.ok(lines.length > 2);
  assert.ok(lines.every((line) => line.width <= 200));
  assert.equal(lines.map((line) => line.text).join(' '), item.text);
  const long = wrapText(words('x'.repeat(100)), roughMeasure);
  assert.ok(long.every((line) => line.width <= 200));
  assert.equal(long.map((line) => line.text).join(''), 'x'.repeat(100));
  assert.equal(wrapText(words('a\n\nb'), roughMeasure).length, 3);
});

test('a picture of a page escapes text and never takes markup from it', () => {
  const scene = withItems(words('<script>"&', 600));
  const svg = pageSvg(scene.pages[0]!, { theme: 'light', measure: roughMeasure });
  assert.ok(!svg.includes('<script>'));
  assert.ok(svg.includes('&#60;script&#62;&#34;&#38;'));
});

const reply = (ops: unknown) => `Done.\n~~~~maxelle-scene\n${JSON.stringify(ops)}\n~~~~`;

test('only finished blocks of operations count', () => {
  const full = reply([{ op: 'remove', id: 'i1' }]);
  assert.equal(extractSceneEdits(full).ops.length, 1);
  assert.equal(extractSceneEdits(full).text, 'Done.');
  assert.deepEqual(extractSceneEdits(full.slice(0, -2)).ops, []);
  assert.equal(extractSceneEdits('~~~~maxelle-scene\n[{,]\n~~~~').cut, true);
  assert.equal(extractSceneEdits('No block.').text, 'No block.');
});

test('an agent builds a deck with layouts and the text fits', () => {
  const long = 'A very long point that goes on and on about many things '.repeat(4);
  const { scene, changed, skipped } = applySceneOps(blankScene('slides'), [
    { op: 'layout', page: 1, layout: 'title', title: 'Spring plan', subtitle: 'What we ship' },
    {
      op: 'add-page',
      after: 1,
      layout: 'bullets',
      title: 'Goals',
      bullets: Array(6).fill(long),
      notes: 'Say why.',
    },
    {
      op: 'add-page',
      after: 1,
      id: 'last',
      layout: 'two-columns',
      title: 'Then',
      left: 'a',
      right: 'b',
    },
    { op: 'add', page: 'last', item: { type: 'text', role: 'caption', text: 'Source: us' } },
    { op: 'theme', name: 'light' },
  ]);
  assert.deepEqual(skipped, []);
  assert.deepEqual(
    scene.pages.map((p) => p.name),
    ['Slide', 'Goals', 'Then'],
  );
  assert.equal(scene.theme, 'light');
  assert.ok(changed.length > 8);
  for (const page of scene.pages)
    for (const item of page.items)
      if (item.type === 'text') assert.ok(textHeight(item, roughMeasure) <= item.height, item.text);
  assert.equal(scene.pages[1]!.notes, 'Say why.');
});

test('an agent changes what it was shown and nothing it was not', () => {
  const start = applySceneOps(blankScene('slides'), [
    { op: 'layout', page: 1, layout: 'bullets', title: 'A', bullets: ['b'] },
  ]).scene;
  const [title, list] = start.pages[0]!.items;
  const { scene, changed, skipped } = applySceneOps(start, [
    { op: 'change', id: title!.id, set: { text: 'B', type: 'image', id: 'evil' } },
    { op: 'remove', id: 'nothing' },
    {
      op: 'add',
      page: 1,
      item: { type: 'image', file: 'secret', x: 0, y: 0, width: 10, height: 10 },
    },
    { op: 'add', page: 9, item: {} },
    { op: 'remove-page', page: 1 },
    { op: 'rm -rf' },
  ]);
  assert.equal(skipped.length, 5);
  assert.deepEqual(changed, [title!.id]);
  assert.equal(scene.pages[0]!.items[1], list);
  assert.equal((scene.pages[0]!.items[0] as TextItem).text, 'B');
});

test('arrange puts items in a grid and the description names every item', () => {
  const start = withItems(box('a', 10, 10), box('b', 500, 300), box('c', 0, 400));
  const { scene } = applySceneOps(start, [
    { op: 'arrange', ids: ['a', 'b', 'c'], as: 'row', gap: 10 },
  ]);
  assert.deepEqual(
    scene.pages[0]!.items.map((i) => [i.x, i.y]),
    [
      [0, 10],
      [110, 10],
      [220, 10],
    ],
  );
  const shown = sceneText(start, 'm');
  for (const id of ['a:', 'b:', 'c:']) assert.ok(shown.includes(id));
  assert.ok(shown.startsWith('<scene m>'));
});

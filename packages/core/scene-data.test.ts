import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applySceneOps,
  blankScene,
  chartFromRows,
  chartRows,
  dataParts,
  decodeItem,
  formatRows,
  layouts,
  pageSvg,
  parseRows,
  roughMeasure,
  sceneText,
  sceneWords,
  type ChartItem,
  type LayoutName,
  type TableItem,
} from './index.js';

const box = { id: 'a', x: 0, y: 0, width: 800, height: 400 };

test('tables and charts are bounded', () => {
  const table = decodeItem({
    ...box,
    type: 'table',
    rows: Array.from({ length: 99 }, (_, i) => Array(i ? 2 : 99).fill(i)),
  }) as TableItem;
  assert.equal(table.rows.length, 30);
  assert.ok(table.rows.every((row) => row.length === 10));
  assert.equal(decodeItem({ ...box, type: 'table', rows: [] }), undefined);
  const chart = decodeItem({
    ...box,
    type: 'chart',
    chart: 'pie',
    labels: Array(99).fill('x'),
    series: Array(9).fill({ name: 'n', values: [1, 'two', Infinity] }),
  }) as ChartItem;
  assert.deepEqual([chart.chart, chart.labels.length, chart.series.length], ['bar', 24, 4]);
  assert.deepEqual(chart.series[0]!.values.slice(0, 4), [1, 0, 0, 0]);
  assert.equal(decodeItem({ ...box, type: 'chart', labels: 1, series: [] }), undefined);
});

test('data is typed as rows and read back', () => {
  assert.deepEqual(parseRows('a | b\n\n c\td '), [
    ['a', 'b'],
    ['c', 'd'],
  ]);
  const data = chartFromRows(parseRows(' | Sales | Costs\nMay | 1,5 | 2\nJune | 3 | x'))!;
  assert.deepEqual(data, {
    labels: ['May', 'June'],
    series: [
      { name: 'Sales', values: [1.5, 3] },
      { name: 'Costs', values: [2, 0] },
    ],
  });
  assert.deepEqual(chartFromRows(parseRows(formatRows(chartRows(data)))), data);
  assert.equal(chartFromRows(parseRows('alone')), undefined);
  assert.equal(chartFromRows(parseRows('| 2025\nMay | 1'))!.series[0]!.name, '2025');
});

test('parts stay inside their item', () => {
  for (const chart of ['bar', 'line'] as const) {
    const item = decodeItem({
      ...box,
      type: 'chart',
      chart,
      labels: ['a', 'b', 'c'],
      series: [{ name: 's', values: [-4, 0, 12] }],
    }) as ChartItem;
    const parts = dataParts(item, roughMeasure);
    assert.ok(parts.length > 8);
    for (const part of parts.filter((p) => !p.rotation)) {
      assert.ok(part.y >= -1 && part.y + part.height <= item.height + 1, JSON.stringify(part));
      assert.ok(part.width > 0 && part.height > 0 && part.x >= -item.width / 6);
    }
  }
  const long = decodeItem({
    ...box,
    height: 120,
    type: 'table',
    size: 40,
    rows: Array(4).fill(['words', 'more words']),
  }) as TableItem;
  const texts = dataParts(long, roughMeasure).filter((p) => p.type === 'text');
  assert.ok(texts.every((t) => t.type === 'text' && t.size < 40 && t.y + t.height <= 121));
});

test('every layout draws, and agents make and change tables and charts', () => {
  let scene = blankScene('slides');
  for (const layout of Object.keys(layouts) as LayoutName[]) {
    const made = applySceneOps(scene, [{ op: 'add-page', layout }]);
    assert.deepEqual(made.skipped, [], layout);
    const page = made.scene.pages.at(-1)!;
    for (const item of page.items)
      assert.ok(item.x >= 0 && item.x + item.width <= 1280 && item.y + item.height <= 720, layout);
    assert.ok(!pageSvg(page, { theme: 'dark', measure: roughMeasure }).includes('NaN'), layout);
    scene = made.scene;
  }
  const made = applySceneOps(blankScene('slides'), [
    {
      op: 'layout',
      page: 1,
      layout: 'chart',
      title: 'T',
      labels: ['x'],
      series: [{ name: 'n', values: [3] }],
    },
    { op: 'add-page', layout: 'table', rows: [['h'], ['v']] },
    { op: 'add-page', layout: 'comparison', left: 'Old\none\ntwo', right: 'New' },
  ]).scene;
  const chart = made.pages[0]!.items.at(-1) as ChartItem;
  assert.deepEqual(chart.labels, ['x']);
  const changed = applySceneOps(made, [
    { op: 'change', id: chart.id, set: { labels: ['y'], chart: 'line' } },
  ]).scene;
  assert.equal((changed.pages[0]!.items.at(-1) as ChartItem).chart, 'line');
  assert.ok(sceneText(changed, 'm').includes('line chart labels ["y"]'));
  assert.ok(sceneWords(changed).includes('y: 3'));
});

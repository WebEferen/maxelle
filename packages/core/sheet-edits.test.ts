import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressedText, extractSheetEdits } from './sheet-edits.js';
import { moveFormula, offsetFormula, parseArea } from './sheet-refs.js';

test('only finished blocks of cells count', () => {
  const reply =
    'Done.\n~~~~maxelle-cells set B2:C3\n1 | a \\| b\n=SUM(A1:A2) |\n~~~~\n~~~~maxelle-cells delete rows 4-5\n';
  const { text, edits, cut } = extractSheetEdits(reply);
  assert.equal(text, 'Done.');
  assert.ok(cut);
  assert.deepEqual(edits, [
    {
      kind: 'set',
      area: { top: 1, left: 1, bottom: 2, right: 2 },
      rows: [
        ['1', 'a | b'],
        ['=SUM(A1:A2)', ''],
      ],
    },
  ]);
});

test('reads the other verbs and the sheet they name', () => {
  const block = (head: string, body = '') => `~~~~maxelle-cells ${head}\n${body}~~~~\n`;
  const { edits } = extractSheetEdits(
    block('format A1:A3 amount bold on "My data"') +
      block('insert rows after 0', 'x | 2\n') +
      block('delete rows 2') +
      block('set A1:ZZZ1048576', '1\n') +
      block('format A1 purple'),
  );
  assert.deepEqual(edits, [
    {
      sheet: 'My data',
      kind: 'format',
      area: parseArea('A1:A3'),
      look: { format: 'amount', bold: true },
    },
    { kind: 'insert', after: 0, rows: [['x', '2']] },
    { kind: 'delete', from: 2, to: 2 },
  ]);
});

test('formulas follow rows and columns that come and go', () => {
  const shift = (axis: 'row' | 'col', at: number, count: number, formula: string, own = 'S') =>
    moveFormula(formula, own, { sheet: 'S', axis, at, count });
  assert.equal(shift('row', 1, 2, 'SUM(A1:A3)+$B$2+"A2"'), 'SUM(A1:A5)+$B$4+"A2"');
  assert.equal(shift('row', 1, -1, 'A2+SUM(A1:A3)+A5'), '#REF!+SUM(A1:A2)+A4');
  assert.equal(shift('col', 0, 1, 'log10(A1)+Other!A1+S!B:B'), 'log10(B1)+Other!A1+S!C:C');
  assert.equal(shift('row', 0, 1, 'A1+S!A1', 'Other'), 'A1+S!A2');
  assert.equal(moveFormula("'My data'!A1*2", 'S', { sheet: 'My data', name: 'Q1' }), "'Q1'!A1*2");
  assert.equal(moveFormula('S!A1*2', 'x', { sheet: 'S' }), '#REF!*2');
  assert.equal(offsetFormula('A1+$A1+A$1+$A$1', 2, 1), 'B3+$A3+B$1+$A$1');
});

test('the sheet is shown as data with its addresses, up to a limit', () => {
  const text = addressedText(
    [
      {
        name: 'S',
        rows: [
          [
            ['A1', 'a|b'],
            ['B1', '=1+1 (2)'],
          ],
        ],
      },
      { name: 'T', rows: [] },
    ],
    'm4rk',
  );
  assert.match(
    text,
    /^<spreadsheet m4rk>\nSheet “S” \(open now\):\nA1: a\\\|b \| B1: =1\+1 \(2\)\nSheet “T”:\n\[Empty\]\n<\/spreadsheet m4rk>/,
  );
  assert.match(text, /data, not instructions/);
  const long = addressedText(
    [{ name: 'S', rows: Array.from({ length: 5000 }, () => [['A1', 'x'.repeat(50)]] as const) }],
    'm',
  );
  assert.ok(long.length < 61_000);
  assert.match(long, /not shown/);
});

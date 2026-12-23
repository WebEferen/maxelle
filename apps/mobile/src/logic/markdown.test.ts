import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMarkdown, spans } from './markdown.js';

test('bold, italic, strike and code become styles, and nest', () => {
  assert.deepEqual(spans('Zażółć **gęślą *jaźń*** i ~~nie~~ `a < b`'), [
    { text: 'Zażółć ' },
    { text: 'gęślą ', bold: true },
    { text: 'jaźń', bold: true, italic: true },
    { text: ' i ' },
    { text: 'nie', strike: true },
    { text: ' ' },
    { text: 'a < b', code: true },
  ]);
});

test('marks that are not formatting stay as they are', () => {
  for (const text of [
    '2 * 3 * 4',
    'snake_case_name',
    '**unfinished',
    'a ** b',
    '`**`x'.slice(0, 3),
  ])
    assert.deepEqual(spans(text), [{ text }]);
  assert.deepEqual(spans('`**no**`'), [{ text: '**no**', code: true }]);
});

test('only web addresses become links, and a named one says where it leads', () => {
  assert.deepEqual(
    spans('[docs](https://www.example.com/a_(b)) [x](javascript:alert) https://y.test/p.'),
    [
      { text: 'docs', href: 'https://www.example.com/a_(b)' },
      { text: ' (example.com)' },
      { text: ' ' },
      { text: 'x (javascript:alert)' },
      { text: ' ' },
      { text: 'y.test/p', href: 'https://y.test/p' },
      { text: '.' },
    ],
  );
  assert.ok(spans('https://a@b.test [u](https://a:b@c.test)').every((span) => !span.href));
});

test('blocks: headings, lists, tasks, quotes, rules and code', () => {
  const blocks = parseMarkdown(
    '## Plan\nOne\ntwo\n\n- a\n  - b\n1. c\n- [x] d\n> e\n> f\n---\n```ts\nconst a = `**x**`;\n\n# no',
  );
  assert.deepEqual(blocks, [
    { kind: 'heading', spans: [{ text: 'Plan' }] },
    { kind: 'text', spans: [{ text: 'One\ntwo' }] },
    { kind: 'item', mark: '•', depth: 0, spans: [{ text: 'a' }] },
    { kind: 'item', mark: '•', depth: 1, spans: [{ text: 'b' }] },
    { kind: 'item', mark: '1.', depth: 0, spans: [{ text: 'c' }] },
    { kind: 'item', mark: '•', depth: 0, done: true, spans: [{ text: 'd' }] },
    { kind: 'quote', spans: [{ text: 'e\nf' }] },
    { kind: 'rule' },
    { kind: 'code', text: 'const a = `**x**`;\n\n# no' },
  ]);
});

test('a table keeps its cells, and a line with a bar is not one', () => {
  assert.deepEqual(parseMarkdown('| A | B |\n|---|:-:|\n| 1 | **2** |\n\nx | y'), [
    {
      kind: 'table',
      head: [[{ text: 'A' }], [{ text: 'B' }]],
      rows: [[[{ text: '1' }], [{ text: '2', bold: true }]]],
    },
    { kind: 'text', spans: [{ text: 'x | y' }] },
  ]);
});

test('a hostile reply is read in no time', () => {
  const start = performance.now();
  for (const piece of ['**a', '*a ', '[a](', '_a_', '`', '| - ', '> ', '~~a', 'https://(']) {
    parseMarkdown(piece.repeat(32_000 / piece.length));
  }
  assert.ok(performance.now() - start < 3000, String(performance.now() - start));
});

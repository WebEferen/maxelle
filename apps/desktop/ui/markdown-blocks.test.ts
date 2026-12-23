import assert from 'node:assert/strict';
import test from 'node:test';
import { blocks, continuation, toggleTask } from './markdown-blocks.js';

const source = [
  '# Title',
  '',
  'A [link][ref] and <img src=x onerror=alert(1)>.',
  '',
  '- [ ] milk',
  '- [x] bread',
  '',
  '| a | b |',
  '| - | - |',
  '| 1 | 2 |',
  '',
  '```js',
  '- [ ] not a task',
  '```',
  '',
  '![cat](https://example.com/cat.png) [run](javascript:alert(1))',
  '',
  '[ref]: https://example.com',
].join('\n');

test('blocks cover the text exactly and leave the rest where it is', () => {
  const found = blocks(source);
  assert.deepEqual(
    found.map(({ type }) => type),
    ['heading-1', 'paragraph', 'list', 'table', 'code', 'paragraph', 'def'],
  );
  assert.equal(found[0] && source.slice(found[0].start, found[0].end), '# Title');
  assert.equal(found[2] && source.slice(found[2].start, found[2].end), '- [ ] milk\n- [x] bread');
});

test('markup stays words, nothing is fetched and only web and mail links are links', () => {
  const html = blocks(source)
    .map((block) => block.html)
    .join('');
  assert.doesNotMatch(html, /<img|<[^>]*\ssrc=|href="javascript/i);
  assert.match(html, /&#60;img/);
  assert.match(html, /href="https:\/\/example\.com"/);
});

test('one task is ticked and cleared, and code is left alone', () => {
  assert.equal(toggleTask('- [ ] a\n- [ ] b', 1), '- [ ] a\n- [x] b');
  assert.equal(toggleTask('1. [x] a', 0), '1. [ ] a');
  assert.equal(toggleTask('```\n- [ ] code\n```\n- [ ] a', 0), '```\n- [ ] code\n```\n- [x] a');
});

test('Enter goes on with a list, a task list and a quote', () => {
  assert.deepEqual(continuation('  - [x] done'), { prefix: '  - [ ] ', empty: false });
  assert.deepEqual(continuation('9. nine'), { prefix: '10. ', empty: false });
  assert.deepEqual(continuation('> '), { prefix: '> ', empty: true });
  assert.equal(continuation('plain'), undefined);
});

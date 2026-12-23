import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv } from './csv.js';

test('reads quoted cells, both separators and line ends', () => {
  assert.deepEqual(parseCsv('a,b\r\n"1,5","say ""hi"""\n\nlast,'), [
    ['a', 'b'],
    ['1,5', 'say "hi"'],
    ['last', ''],
  ]);
  assert.deepEqual(parseCsv('\ufeffa;b\n1,5;2\n'), [
    ['a', 'b'],
    ['1,5', '2'],
  ]);
  assert.deepEqual(parseCsv('a\nb\nc', 2), [['a'], ['b']]);
});

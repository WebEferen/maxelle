import assert from 'node:assert/strict';
import test from 'node:test';
import { oneLine } from './index.js';

test('one line of a reply holds its words without the marks', () => {
  assert.equal(
    oneLine('W czacie **„Privacy Policy”** dla [maxelle.ai](https://maxelle.ai). *Widzę* `kod`.'),
    'W czacie „Privacy Policy” dla maxelle.ai. Widzę kod.',
  );
  assert.equal(
    oneLine('## Plan\n\n- [ ] first\n- second\n\n---\n> said'),
    'Plan first second said',
  );
  assert.equal(oneLine('| Day | Who |\n| --- | :-: |\n| Mon | Ann |'), 'Day, Who Mon, Ann');
  assert.equal(oneLine('```ts\nconst a = 1;\n```'), 'const a = 1;');
  assert.equal(oneLine('see [x](https://a.b/c_(d))'), 'see x');
});

test('marks that are part of the words stay', () => {
  for (const text of ['2 * 3 * 4', 'snake_case_name', 'ask in #Marketing', 'C# and a_b', '5 ** 2'])
    assert.equal(oneLine(text), text);
});

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTokenizer, spansOf, windows } from './pii-decode.js';
import { createPrivacy } from './privacy.js';

test('tokens keep the place of their letters, and unknown signs fall back to bytes', () => {
  const tokenize = createTokenizer({
    vocab: { '▁': 0, '▁J': 1, an: 2, '▁Jan': 3, '<0xC5>': 4, '<0x82>': 5 },
    merges: [
      ['▁', 'J'],
      ['a', 'n'],
      ['▁J', 'an'],
    ],
  });
  assert.deepEqual(tokenize('Jan Jan ł'), [
    { id: 3, start: 0, end: 3 },
    { id: 3, start: 3, end: 7 },
    { id: 0, start: 7, end: 8 },
    { id: 4, start: 8, end: 9 },
    { id: 5, start: 8, end: 9 },
  ]);
});

test('every token is read once, away from the edges of its window', () => {
  const all = windows(1000, 510, 128);
  assert.deepEqual(
    all.map(({ keepFrom, keepTo }) => [keepFrom, keepTo]),
    [
      [0, 446],
      [446, 828],
      [828, 1000],
    ],
  );
  assert.deepEqual(windows(3), [{ from: 0, to: 3, keepFrom: 0, keepTo: 3 }]);
});

test('words of one name are joined, the next name and short numbers are not', () => {
  const labels = ['O', 'B-PERSON_NAME', 'I-PERSON_NAME', 'B-PHONE_NUMBER'];
  const text = 'Pan Jan Kowalski, Anna 12.';
  const tokens = [...text.matchAll(/\p{L}+|\p{N}+|\S/gu)].map((match) => ({
    id: 0,
    start: match.index,
    end: match.index + match[0].length,
  }));
  const said: Record<string, number> = { Jan: 1, Kowalski: 2, Anna: 1, '12': 3 };
  const spans = spansOf(
    text,
    tokens,
    (index) => {
      const label = said[text.slice(tokens[index]!.start, tokens[index]!.end)] ?? 0;
      return labels.map((_, at) => (at === label ? 1 : 0));
    },
    labels,
  );
  assert.deepEqual(
    spans.map(({ start, end }) => text.slice(start, end)),
    ['Jan Kowalski', 'Anna'],
  );
});

test('the model is loaded for one document and ended after it', async (context) => {
  const folder = await mkdtemp(join(tmpdir(), 'maxelle-privacy-'));
  const script = join(folder, 'worker.mjs');
  await writeFile(
    script,
    `process.on('message', ({ id, texts }) => {
      if (texts[0] === 'fail') process.exit(1);
      process.send({ id, value: texts.map(() => [{ start: 0, end: 1, label: String(process.pid) }]) });
    });`,
  );
  const model: { folder?: string } = {};
  const privacy = createPrivacy({ folder: async () => model.folder }, script);
  context.after(async () => {
    privacy.close();
    await rm(folder, { recursive: true, force: true });
  });
  await assert.rejects(privacy.find({ texts: ['a'] }), /Download the model/);
  model.folder = folder;
  const first = await privacy.find({ texts: ['a'], more: true });
  assert.equal(privacy.loaded(), true);
  const second = await privacy.find({ texts: ['b'] });
  assert.equal(second.found[0]![0]!.label, first.found[0]![0]!.label);
  assert.equal(privacy.loaded(), false);
  await assert.rejects(privacy.find({ texts: ['fail'] }), /stopped working/);
  assert.equal(privacy.loaded(), false);
  await privacy.find({ texts: ['c'] });
  await assert.rejects(privacy.find({ texts: ['x'.repeat(60_001)] }), /Too much/);
});

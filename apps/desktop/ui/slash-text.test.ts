import assert from 'node:assert/strict';
import test from 'node:test';
import { slashChoices, slashQuery } from './slash-text.js';

test('a slash opens the list only at the start of a word', () => {
  assert.deepEqual(slashQuery('/ji', 3), { start: 0, query: 'ji' });
  assert.deepEqual(slashQuery('ask /', 5), { start: 4, query: '' });
  for (const text of ['12/24', 'src/app', '/usr/bin', 'a / b'])
    assert.equal(slashQuery(text, text.length), null, text);
});

test('browser and computer come first, then integrations, their tools and the built-in actions', () => {
  const docs = {
    name: 'Docs',
    problem: '',
    tools: [{ name: 'search_pages', description: 'Find pages' }],
  };
  const all = slashChoices([docs], '');
  assert.deepEqual(
    all.slice(0, 5).map((choice) => choice.title),
    ['Use the browser', 'Use this computer', 'Docs', 'search_pages', 'Model and context'],
  );
  assert.equal(slashChoices([docs], '', true)[2].insert, 'Use the cloud computer: ');
  assert.equal(slashChoices([docs], 'search pages').length, 1);
  assert.equal(slashChoices([docs], 'search_pages')[0].insert, 'Use Docs search_pages: ');
  assert.ok(slashChoices([], '').some((choice) => choice.command === 'open-integrations'));
});

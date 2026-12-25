import assert from 'node:assert/strict';
import test from 'node:test';
import { slashQuery } from '@maxelle/core';
import { slashChoices } from './slash-text.js';

test('a slash opens the list only at the start of a word', () => {
  assert.deepEqual(slashQuery('/ji', 3), { start: 0, query: 'ji' });
  assert.deepEqual(slashQuery('ask /', 5), { start: 4, query: '' });
  for (const text of ['12/24', 'src/app', '/usr/bin', 'a / b'])
    assert.equal(slashQuery(text, text.length), null, text);
});

test('teamwork comes first, then browser and computer, integrations, their tools and the built-in actions', () => {
  const docs = {
    id: 'docs',
    name: 'Docs',
    problem: '',
    tools: [{ name: 'search_pages', description: 'Find pages' }],
  };
  const all = slashChoices([docs], '');
  assert.deepEqual(
    all.slice(0, 6).map((choice) => choice.title),
    [
      'Work as a team',
      'Use the browser',
      'Use this computer',
      'Docs',
      'search_pages',
      'Model and context',
    ],
  );
  assert.equal(slashChoices([docs], '', true)[3].insert, 'Use the cloud computer: ');
  assert.equal(slashChoices([], 'coord')[0].insert, 'Work on this as a team: ');
  assert.equal(slashChoices([docs], 'search pages').length, 1);
  assert.equal(slashChoices([docs], 'search_pages')[0].insert, 'Use Docs search_pages: ');
  assert.ok(slashChoices([], '').some((choice) => choice.command === 'open-integrations'));
});

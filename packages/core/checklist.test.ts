import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyChecklist,
  createRoom,
  createWorkspace,
  extractChecklist,
  openChecklist,
  parseWorkspace,
  setChecklist,
} from './index.js';

test('steps are added, started, finished and dropped', () => {
  const list = applyChecklist([], ['add: Read', 'add:  Fix it ', 'add: Ship', 'start: 1']);
  assert.deepEqual(
    applyChecklist(list, ['done: 1', 'start: #2', 'drop: 3', 'done: 9', 'sing: 1']),
    [
      { id: 1, text: 'Read', state: 'done' },
      { id: 2, text: 'Fix it', state: 'doing' },
    ],
  );
});

test('a finished list is no longer sent and makes way for the next one', () => {
  const done = applyChecklist([], ['add: Read', 'done: 1']);
  assert.equal(openChecklist(done), '');
  assert.deepEqual(applyChecklist(done, ['add: Next']), [{ id: 1, text: 'Next', state: 'todo' }]);
});

test('the block leaves the reply and the list stays with its chat', () => {
  const found = extractChecklist('On it.\n```maxelle-list\nadd: Read\nstart: 1\n```');
  assert.equal(found.text, 'On it.');
  const state = createRoom(createWorkspace(), { id: 'r', title: 'T', agentIds: ['maxelle'] });
  const kept = setChecklist(state, 'r', applyChecklist([], found.changes));
  assert.deepEqual(parseWorkspace(structuredClone(kept)).rooms[0].list, [
    { id: 1, text: 'Read', state: 'doing' },
  ]);
  assert.equal(setChecklist(kept, 'r', []).rooms[0].list, undefined);
});

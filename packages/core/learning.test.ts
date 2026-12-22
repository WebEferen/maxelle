import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from './index.js';

function talk(items: core.LearnedItem[], agentIds = ['mira'], groupId = '') {
  let state = core.createWorkspace();
  if (groupId) state = core.createRoomGroup(state, { id: groupId, name: 'Client' });
  state = core.createRoom(state, { id: 'room', title: 'Offer', agentIds });
  if (groupId) state = core.moveRoom(state, 'room', groupId);
  state = core.addMessage(state, 'room', {
    id: 'm',
    role: 'assistant',
    agentId: 'mira',
    text: 'Ok',
  });
  return core.acceptMemory(core.proposeMemory(state, 'room', 'm', items), 'room', 'm');
}
const item = (scope: core.LearnedScope, text: string, replaces = '') => ({ scope, text, replaces });
const notes = (state: core.Workspace) => core.assistantOf(state).memory;
const seen = (state: core.Workspace, agentId: string, roomId = 'room') =>
  core.visibleMemory(state, { agentId, roomId, cloud: false }).map((note) => note.text);

test('a block becomes notes and never stays in the reply', () => {
  const reply =
    'Sure.\n```maxelle-memory\n[{"scope":"agent","text":" Short  answers. "},{"scope":"world","text":"x"}]\n```';
  assert.deepEqual(core.extractMemory(reply), {
    text: 'Sure.',
    items: [item('agent', 'Short answers.')],
  });
  assert.deepEqual(core.extractMemory('Hi\n```maxelle-memory\n{broken'), { text: 'Hi', items: [] });
});

test('each scope reaches only its own conversations', () => {
  let state = talk(
    [item('global', 'Lives in Gdynia'), item('group', 'Client pays late'), item('chat', 'Draft 2')],
    ['mira', 'niko'],
    'group',
  );
  state = core.createRoom(state, { id: 'same', title: 'B', agentIds: ['niko'] });
  state = core.moveRoom(state, 'same', 'group');
  state = core.createRoom(state, { id: 'other', title: 'C', agentIds: ['niko'] });
  assert.equal(seen(state, 'niko').length, 3);
  assert.deepEqual(seen(state, 'niko', 'same'), ['Lives in Gdynia', 'Client pays late']);
  assert.deepEqual(seen(state, 'niko', 'other'), ['Lives in Gdynia']);
  assert.deepEqual(core.parseWorkspace(JSON.parse(JSON.stringify(state))), state);
  const without = core.deleteRoomGroup(state, 'group');
  assert.ok(!notes(without).some((note) => note.scope.kind === 'group'));
  assert.deepEqual(core.parseWorkspace(JSON.parse(JSON.stringify(without))), without);
});

test('an agent corrects its own note, Undo restores it, and repeats are dropped', () => {
  let state = talk([item('agent', 'Short answers.')]);
  const first = notes(state)[0];
  assert.equal(first.origin.label, 'Learned by Mira');
  const again = (text: string, replaces = '') => {
    const id = core.newId();
    state = core.addMessage(state, 'room', { id, role: 'assistant', agentId: 'mira', text: 'Ok' });
    state = core.proposeMemory(state, 'room', id, [item('agent', text, replaces)]);
    state = core.acceptMemory(state, 'room', id);
    return id;
  };
  again('short answers');
  assert.equal(notes(state).length, 1);
  const id = again('Long answers.', first.id);
  assert.deepEqual(
    notes(state).map((note) => note.text),
    ['Long answers.'],
  );
  state = core.undoMemory(state, 'room', id);
  assert.deepEqual(
    notes(state).map((note) => note.text),
    ['Short answers.'],
  );
  state = core.undoMemory(state, 'room', 'm');
  assert.equal(notes(state).length, 0);
});

test('notes written by the person cannot be replaced by an agent', () => {
  const state = core.saveMemory(core.createWorkspace(), {
    id: 'mine',
    text: 'Vegetarian',
    scope: { kind: 'user' },
  });
  const reply = '```maxelle-memory\n[{"scope":"global","text":"Eats meat","replaces":"n1"}]\n```';
  assert.equal(core.extractMemory(reply, notes(state)).items[0].replaces, '');
});

test('what an agent learned about itself also holds in a shared conversation', () => {
  let state = talk([item('agent', 'Short answers.')], ['mira', 'niko']);
  assert.deepEqual(seen(state, 'mira'), ['Short answers.']);
  assert.deepEqual(seen(state, 'niko'), []);
  state = core.setConsent(state, { agentMemory: false });
  assert.equal(core.learningOn(state), false);
  assert.equal(core.assistantOf(state).consents.cloudMemory, false);
});

test('effort belongs to a model and is dropped when the model changes', () => {
  let state = core.setSettings(core.createWorkspace(), { provider: 'openai', model: 'a' });
  state = core.setSettings(state, { effort: 'high' });
  assert.equal(core.parseWorkspace(JSON.parse(JSON.stringify(state))).settings.effort, 'high');
  assert.equal(core.setSettings(state, { dictation: 'en-US' }).settings.effort, 'high');
  assert.equal(core.setSettings(state, { model: 'b' }).settings.effort, undefined);
});

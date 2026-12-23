import assert from 'node:assert/strict';
import test from 'node:test';
import { addMessage, createRoom, createWorkspace, type Workspace } from '@maxelle/core';
import { FocusMode, type FocusHost } from './focus-mode.js';

function setup() {
  let state: Workspace = createWorkspace();
  const said: string[] = [];
  const busy = new Set<string>();
  const errors = new Map<string, string>();
  const host: FocusHost = {
    current: () => state,
    busy: (id) => busy.has(id),
    error: (id) => errors.get(id) ?? '',
    live: () => undefined,
    draft: () => 'Half a',
    computer: () => true,
    hasKey: () => false,
    push: async () => {},
    async say(roomId, text) {
      said.push(roomId + '|' + text);
      const id = roomId || 'room' + said.length;
      if (!roomId) state = createRoom(state, { id, title: text, agentIds: ['maxelle'] });
      state = addMessage(state, id, { role: 'user', text });
      state = addMessage(state, id, { role: 'assistant', agentId: 'maxelle', text: 'Done.' });
      return id;
    },
  };
  return { focus: new FocusMode(host), said, busy, errors };
}

test('the helper keeps one conversation and starts a new one after a long pause', async () => {
  const { focus, said } = setup();
  await focus.say('First');
  await focus.say('Second');
  assert.deepEqual(said, ['|First', 'room1|Second']);
  assert.equal(focus.state().text, 'Done.');
  await focus.say('Later', [], Date.now() + 3_600_000);
  assert.equal(said[2], '|Later');
});

test('it shows the growing reply, then the result or the way out of a problem', async () => {
  const { focus, said, busy, errors } = setup();
  await focus.say('First');
  busy.add('room1');
  assert.equal(focus.state().text, 'Half a');
  assert.ok(focus.state().phrase);
  await focus.say('Too early');
  assert.equal(said.length, 1);
  busy.clear();
  errors.set('room1', 'Turn on “Use the apps on this computer” in Settings, Permissions.');
  assert.equal(focus.state().fix, 'permissions');
});

test('news waits until the person has looked, and a reply shown here is marked as such', async () => {
  const { focus } = setup();
  focus.set(true);
  await focus.say('First');
  focus.tell({ id: 'room:room1:m', title: 'Maxelle', body: 'First' });
  focus.tell({ id: 'task:a', title: 'Task', body: 'Call the bank' });
  focus.tell({ id: 'task:a', title: 'Task', body: 'Call the bank' });
  assert.deepEqual(
    focus.state().news.map(({ id, own }) => [id, own]),
    [
      ['room:room1:m', true],
      ['task:a', false],
    ],
  );
  focus.seen();
  assert.equal(focus.state().news.length, 0);
  focus.set(false);
});

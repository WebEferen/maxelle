import assert from 'node:assert/strict';
import test from 'node:test';
import { addMessage, createRoom, createWorkspace } from '@maxelle/core';
import { replyContext, say } from './chat.js';
import { erased, nameable, pick, suggestions } from './named.js';

function chats() {
  const workspace = createRoom(createWorkspace(), {
    id: 'a',
    title: 'Trip to Rome',
    agentIds: ['maxelle'],
  });
  return addMessage(workspace, 'a', { role: 'user', text: 'We fly on Friday at 7.' });
}

test('"#" offers chats by any word, and one Backspace removes a name', () => {
  const choices = nameable(chats());
  assert.deepEqual(
    suggestions('look at #rom', choices).map(({ title }) => title),
    ['Trip to Rome'],
  );
  assert.deepEqual(suggestions('mail@x #', []), []);
  assert.deepEqual(suggestions('no mark', choices), []);
  const text = pick('look at #rom', 'Trip to Rome');
  assert.equal(text, 'look at #Trip to Rome ');
  const names = ['Trip to Rome'];
  assert.equal(erased(text, text.slice(0, -1), names), 'look at #Trip to Rome');
  assert.equal(erased('look at #Trip to Rome', 'look at #Trip to Rom', names), 'look at ');
  assert.equal(erased('abc', 'ab', names), 'ab');
});

test('a reply on the phone reads a named chat, unless it stays on the computer', () => {
  const [choice] = nameable(chats());
  const cloud = chats();
  cloud.settings = { ...cloud.settings, provider: 'anthropic' };
  const said = say(cloud, '', 'When do we fly, #Trip to Rome?', 'maxelle', [], [choice!]);
  const room = said.workspace.rooms.find(({ id }) => id === said.roomId)!;
  assert.equal(room.messages[0]!.mentions?.[0]?.id, 'a');
  const agent = said.workspace.agents[0]!;
  const context = replyContext(said.workspace, room, agent);
  assert.match(JSON.stringify(context.messages), /We fly on Friday/);
  assert.equal(context.read?.chats[0]?.roomId, 'a');

  const local = {
    ...said.workspace,
    settings: { ...said.workspace.settings, provider: 'ollama' as const },
  };
  const held = replyContext(local, room, agent);
  assert.doesNotMatch(JSON.stringify(held.messages), /We fly on Friday/);
  assert.match(JSON.stringify(held.messages), /stays on this computer/);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { addMessage, createRoom, createWorkspace } from '@maxelle/core';
import { replyContext, say } from './chat.js';
import { caretAfter, erased, forComputer, nameable, offers } from './named.js';

const alone = { computer: false, cloudComputer: false };
const all = { computer: true, cloudComputer: true };
const titled = (
  text: string,
  caret = text.length,
  reach = all,
  picked: { title: string }[] = [],
) => {
  const workspace = chats();
  return offers(text, caret, {
    agents: workspace.agents,
    members: ['maxelle'],
    chats: nameable(workspace, reach),
    picked,
    reach,
  });
};
const titlesOf = (...from: Parameters<typeof titled>) =>
  titled(...from).found.map(({ title }) => title);

function chats() {
  const workspace = createRoom(createWorkspace(), {
    id: 'a',
    title: 'Trip to Rome',
    agentIds: ['maxelle'],
  });
  return addMessage(workspace, 'a', { role: 'user', text: 'We fly on Friday at 7.' });
}

test('"#" offers chats by any word, and one Backspace removes a name', () => {
  assert.deepEqual(titlesOf('look at #rom'), ['#Trip to Rome']);
  assert.deepEqual(titlesOf('mail@x#'), []);
  assert.deepEqual(titlesOf('no mark'), []);
  assert.equal(titled('look at #rom').found[0]!.insert, '#Trip to Rome ');
  assert.deepEqual(titlesOf('#Trip to Rome ', 14, all, [{ title: 'Trip to Rome' }]), []);
  const text = 'look at #Trip to Rome ';
  const names = ['Trip to Rome'];
  assert.equal(erased(text, text.slice(0, -1), names), 'look at #Trip to Rome');
  assert.equal(erased('look at #Trip to Rome', 'look at #Trip to Rom', names), 'look at ');
  assert.equal(erased('abc', 'ab', names), 'ab');
});

test('a reply on the phone reads a named chat, unless it stays on the computer', () => {
  const [choice] = nameable(chats(), alone);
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

test('"@" offers agents, and says who is not in the conversation yet', () => {
  const { start, found } = titled('ask @', 5);
  assert.equal(start, 4);
  assert.deepEqual(
    found.map(({ title }) => title),
    chats().agents.map(({ name }) => '@' + name),
  );
  assert.doesNotMatch(found[0]!.note, /will join/);
  assert.match(found[1]!.note, /will join/);
  assert.deepEqual(titlesOf('@mir'), ['@Mira']);
  assert.deepEqual(titlesOf('ann@mir'), []);
});

test('the lists open where the caret is, not only at the end', () => {
  assert.deepEqual(titlesOf('ask @mi about it', 7), ['@Mira']);
  assert.deepEqual(titlesOf('ask @mi about it'), []);
  for (const [before, after, caret] of [
    ['#s', '#ss', 3],
    ['ask about', 'ask @about', 5],
    ['abc', 'ab', 2],
    ['say teh', 'say the ', 8],
    ['', '@', 1],
  ] as const)
    assert.equal(caretAfter(before, after), caret, after);
});

test('"/" offers only what this phone can start', () => {
  const own = ['Work as a team', 'New task', 'New event', 'Model', 'What Maxelle knows'];
  assert.deepEqual(titlesOf('/', 1, alone), own);
  assert.equal(titlesOf('/', 1).length, own.length + 3);
  assert.deepEqual(titlesOf('/brow'), ['Use the browser']);
  assert.deepEqual(titlesOf('src/app'), []);
});

test('work for a computer goes there at once', () => {
  const message = (text: string, kind?: 'chat' | 'document') => ({
    ...chats().rooms[0]!.messages[0]!,
    text,
    ...(kind ? { mentions: [{ kind, id: 'd', title: 'Plan' }] } : {}),
  });
  assert.ok(forComputer(message('Use my computer: open Notes')));
  assert.ok(forComputer(message('Sum up #Plan', 'document')));
  assert.ok(!forComputer(message('Sum up #Plan', 'chat')));
  assert.ok(!forComputer(message('How do I use my computer?')));
});

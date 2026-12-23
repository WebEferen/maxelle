import assert from 'node:assert/strict';
import test from 'node:test';
import { extractCode, setCodeOffer } from './code-offer.js';
import { addMessage, createRoom, createWorkspace, parseWorkspace } from './index.js';

test('an offer of code work is read from a reply and kept with nothing of this computer', () => {
  const found = extractCode(
    'I can do it.\n```maxelle-code\n{"task":"Fix the test","path":"x"}\n```',
  );
  assert.deepEqual(found, { text: 'I can do it.', code: { task: 'Fix the test' } });
  assert.equal(extractCode('```maxelle-code\nnot json\n```').code, undefined);

  let state = createRoom(createWorkspace(), { id: 'r', title: 'Room', agentIds: ['maxelle'] });
  state = addMessage(state, 'r', { id: 'm', role: 'assistant', agentId: 'maxelle', text: 'Sure' });
  const offered = setCodeOffer(state, 'r', 'm', { state: 'offered', task: 'Fix the test' });
  const stored = JSON.parse(JSON.stringify(offered));
  stored.rooms.at(-1).messages[0].code.path = '/somewhere/project';
  const message = parseWorkspace(stored).rooms.find((room) => room.id === 'r')!.messages[0];
  assert.deepEqual(message.code, { state: 'offered', task: 'Fix the test' });
  // A workspace from before the Code tab opens as it did.
  assert.deepEqual(parseWorkspace(JSON.parse(JSON.stringify(state))), state);
});

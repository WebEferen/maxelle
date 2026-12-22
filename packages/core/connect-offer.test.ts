import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from './index.js';
import { parseWorkspace } from './decode.js';

const block = (value: string) => 'I will set it up.\n\n```maxelle-connect\n' + value + '\n```';

test('a request to connect leaves the text and keeps only a safe address', () => {
  assert.deepEqual(
    core.extractConnect(block('{"service":"Suno","url":"https://api.suno.com/mcp"}')),
    {
      text: 'I will set it up.',
      connect: { service: 'Suno', url: 'https://api.suno.com/mcp' },
    },
  );
  for (const url of [
    'http://a.com/mcp',
    'https://u:p@a.com/mcp',
    'https://a.com/mcp?key=1',
    'x',
    7,
  ])
    assert.equal(core.decodeConnect({ service: 'A', url })?.url, '');
  assert.equal(core.extractConnect(block('{"service":" "}')).connect, undefined);
  assert.equal(core.extractConnect(block('nonsense')).text, 'I will set it up.');
});

test('the state of a connection survives a restart, and a key has no place in it', () => {
  let state = core.createRoom(core.createWorkspace(), { id: 'r', agentIds: ['maxelle'] });
  state = core.addMessage(state, 'r', {
    id: 'm',
    role: 'assistant',
    agentId: 'maxelle',
    text: 'Ok',
  });
  state = core.setConnect(state, 'r', 'm', { service: 'Suno' });
  state = core.setConnect(state, 'r', 'm', { state: 'connected' });
  const saved = JSON.parse(JSON.stringify(state));
  saved.rooms[0].messages[0].connect.token = 'secret';
  assert.deepEqual(parseWorkspace(saved).rooms[0].messages[0].connect, {
    state: 'connected',
    service: 'Suno',
    url: '',
  });
});

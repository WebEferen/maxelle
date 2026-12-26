import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from './index.js';
import { parseWorkspace } from './decode.js';

const block = (value: string) =>
  'Here is what is around you.\n\n```maxelle-nearby\n' + value + '\n```';

test('a request to look around leaves the text and keeps one short line', () => {
  assert.deepEqual(core.extractNearby(block('{"query":"  cafe with\\noutdoor seating "}')), {
    text: 'Here is what is around you.',
    nearby: { query: 'cafe with outdoor seating' },
  });
  assert.equal(core.decodeNearby({ query: 'a'.repeat(200) })?.query.length, 80);
  for (const value of ['{"query":" "}', '{"query":7}', 'nonsense'])
    assert.deepEqual(core.extractNearby(block(value)), { text: 'Here is what is around you.' });
  assert.deepEqual(core.extractNearby('No block.'), { text: 'No block.' });
});

test('the query of a reply survives a restart and is read strictly', () => {
  let state = core.createRoom(core.createWorkspace(), { id: 'r', agentIds: ['maxelle'] });
  state = core.addMessage(state, 'r', {
    id: 'm',
    role: 'assistant',
    agentId: 'maxelle',
    text: 'Here is what is around you.',
    nearby: { query: 'pharmacy' },
  });
  const saved = JSON.parse(JSON.stringify(state)) as core.Workspace;
  assert.deepEqual(parseWorkspace(saved).rooms[0]!.messages[0]!.nearby, { query: 'pharmacy' });
  saved.rooms[0]!.messages[0]!.nearby = { query: '' };
  assert.throws(() => parseWorkspace(saved), /message\.nearby/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from './index.js';

const id = '00000000-0000-4000-8000-000000000001';
const mac = { id: 'mac', name: 'MacBook' };
const withFile = () =>
  core.addMessage(
    core.createRoom(core.createWorkspace(), { id: 'r', title: 'Trip', agentIds: ['mira'] }),
    'r',
    {
      role: 'assistant',
      agentId: 'mira',
      text: 'Here.',
      files: [{ id, name: 'Plan.pdf', size: 9 }],
    },
  );

test('a file that a message shows is wanted until it is answered', () => {
  const asked = core.askFile(withFile(), id);
  assert.deepEqual(core.wantedFiles(asked), [id]);
  assert.deepEqual(core.wantedFiles(core.askFile(core.createWorkspace(), id)), []);
  const ready = core.answerFile(asked, id, mac, { parts: 2 });
  assert.deepEqual(core.wantedFiles(ready), []);
  assert.ok(core.fileReady(ready.fileAsks![0]));
  assert.ok(!core.fileReady(ready.fileAsks![0], new Date(Date.now() + 60 * 60_000)));
  assert.deepEqual(core.parseWorkspace(JSON.parse(JSON.stringify(ready))), ready);
  assert.deepEqual(core.dropFileAsk(ready, id).fileAsks, []);
});

test('an answer after the person stopped waiting changes nothing', () => {
  const state = withFile();
  assert.equal(core.answerFile(state, id, mac, { error: 'Gone' }), state);
});

test('a broken request is left out', () => {
  const read = core.decodeFileAsks([{ id, at: 'x' }, { id, at: '2026-12-23', state: 'ready' }, 1]);
  assert.deepEqual(read, []);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { extractFolder, ownWords, parseWorkspace, setFolderAsk, type Workspace } from './index.js';

const state = (): Workspace =>
  parseWorkspace({
    version: 1,
    profile: { name: 'Sam', about: '' },
    settings: { provider: 'ollama', model: 'm', notifications: false },
    agents: [{ id: 'mira', name: 'Mira', role: 'Work', instructions: '' }],
    rooms: [
      {
        id: 'r',
        title: 'Fix',
        agentIds: ['mira'],
        createdAt: '2026-01-01T00:00:00.000Z',
        messages: [
          {
            id: 'a',
            role: 'assistant',
            agentId: 'mira',
            text: 'I need your folder.',
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        ],
      },
    ],
    tasks: [],
    events: [],
  });

test('a folder is only asked for, and the question is kept without any path', () => {
  const found = extractFolder('I need it.\n```maxelle-folder\n{"why":"To fix\\nthe test."}\n```');
  assert.deepEqual(found, { text: 'I need it.', why: 'To fix the test.' });
  assert.deepEqual(extractFolder('```maxelle-folder\n{"path":"/etc"}\n```'), { text: '' });
  const asked = setFolderAsk(state(), 'r', 'a', { state: 'asked', why: found.why! });
  assert.deepEqual(parseWorkspace(structuredClone(asked)), asked);
  assert.ok(!ownWords(asked.rooms[0]));
});

test('a reply that read a folder counts as carrying foreign data', () => {
  const [room] = state().rooms;
  assert.ok(ownWords(room));
  const read = {
    connector: 'folder',
    connectorName: 'Folder',
    tool: 'Read 1 file',
    status: 'ok' as const,
    detail: '',
  };
  assert.ok(!ownWords({ ...room, messages: [{ ...room.messages[0], steps: [read] }] }));
});

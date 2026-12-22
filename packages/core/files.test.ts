import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addMessage,
  createRoom,
  createWorkspace,
  parseWorkspace,
  deleteRoom,
  droppedFiles,
  extractFiles,
  fileName,
} from './index.js';

const id = '11111111-2222-3333-4444-555555555555';

test('a file block leaves the reply and keeps code fences and app blocks inside it', () => {
  const content = '# Plan\n\n```js\nlet a;\n```\n\n```maxelle-connect\n{"service":"X"}\n```';
  const reply = `Here it is.\n\n~~~~maxelle-file Trip: plan.pdf\n${content}\n~~~~\n\nAnything else?`;
  assert.deepEqual(extractFiles(reply), {
    text: 'Here it is.\n\n\n\nAnything else?',
    files: [{ name: 'Trip- plan.pdf', content }],
    cut: false,
  });
});

test('several files, other fences and unknown endings', () => {
  const { files, text } = extractFiles(
    '```maxelle-file name="a.csv"\nx,y\n```\n~~~~maxelle-file run.command\nrm\n~~~~',
  );
  assert.deepEqual(
    files.map((file) => file.name),
    ['a.csv', 'run.command.md'],
  );
  assert.equal(text, '');
});

test('a file the model did not finish is not made', () => {
  assert.deepEqual(extractFiles('Ready.\n~~~~maxelle-file a.pdf\n# Half'), {
    text: 'Ready.',
    files: [],
    cut: true,
  });
  assert.deepEqual(extractFiles('Plain ~~~~ text'), {
    text: 'Plain ~~~~ text',
    files: [],
    cut: false,
  });
});

test('names cannot leave their folder or hide their ending', () => {
  assert.equal(fileName('../../etc/passwd.txt'), 'etc-passwd.txt');
  assert.equal(fileName('.hidden.pdf'), 'hidden.pdf');
  assert.equal(fileName('a\u202efdp.txt'), 'a-fdp.txt');
  assert.equal(fileName('con.txt'), 'con-.txt');
  assert.equal(fileName('...'), '');
  assert.equal(fileName('ż'.repeat(300) + '.pdf').length, 120);
});

test('a message can be only a file, and deleting its conversation drops the file', () => {
  let state = createRoom(createWorkspace(), { id: 'r', title: 'T', agentIds: ['maxelle'] });
  assert.throws(() => addMessage(state, 'r', { role: 'user', text: '' }));
  state = addMessage(state, 'r', {
    role: 'user',
    text: '',
    files: [{ id, name: 'a.pdf', size: 3 }],
  });
  assert.deepEqual(parseWorkspace(JSON.parse(JSON.stringify(state))), state);
  assert.deepEqual(droppedFiles(state, deleteRoom(state, 'r')), [id]);
  assert.deepEqual(droppedFiles(state, state), []);
  const bad = JSON.parse(JSON.stringify(state).replace('a.pdf', 'a.command'));
  assert.throws(() => parseWorkspace(bad));
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addDocument,
  addMessage,
  createRoom,
  createWorkspace,
  decodeFile,
  deleteDocument,
  droppedFiles,
  fileName,
  keepWritten,
  parseWorkspace,
  wireName,
  wireWorkspace,
  writtenScene,
} from './index.js';
import { split } from '../sync/records.js';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('a written deck counts only whole operations and says what it left out', () => {
  const whole =
    '[{"op":"layout","page":1,"layout":"title","title":"Plan"},{"op":"remove","id":"x"}';
  const made = writtenScene('slides', whole + ',{"op":"add-pa');
  assert.equal(made?.scene.pages.length, 1);
  assert.deepEqual(made?.skipped, ['2 remove: no item with this id']);
  assert.equal(writtenScene('slides', '# Not a list'), undefined);
});

test('an earlier version of the app can keep a message with a new kind of file', () => {
  for (const name of [
    'Deck.maxslides',
    'Board.maxcanvas',
    'Page.html',
    'x'.repeat(111) + '.html',
  ]) {
    assert.equal(fileName(name), name);
    const wire = wireName(name);
    // What an earlier version asks of a name: a known ending, and one it would not change.
    assert.match(wire, /\.txt$/);
    assert.equal(fileName(wire), wire);
    const back = decodeFile({ id: id(1), name: wire, size: 1 });
    assert.equal(back?.name, name.length > 107 ? back?.name : name);
    assert.match(back!.name, /\.(html|maxslides|maxcanvas)$/);
  }
  assert.equal(wireName('notes.md'), 'notes.md');

  const file = { id: id(2), name: 'Deck.maxslides', size: 3 };
  let state = createRoom(createWorkspace(), {
    id: 'r',
    agentIds: [createWorkspace().agents[0]!.id],
    createdAt: new Date().toISOString(),
  });
  const room = state.rooms[0]!;
  state = addMessage(state, room.id, {
    id: 'm',
    role: 'assistant',
    agentId: room.agentIds[0]!,
    text: 'Here.',
    files: [file],
  });
  state = keepWritten(state, room.id, [file], room.agentIds[0]!, () => 'doc');
  const sent = split(state).get(`message:${room.id}:m`) as { files: { name: string }[] };
  assert.equal(sent.files[0]!.name, 'Deck.maxslides.maxelle.txt');
  const written = JSON.parse(JSON.stringify(wireWorkspace(state))) as unknown;
  assert.ok(!JSON.stringify(written).includes('Deck.maxslides"'));
  const read = parseWorkspace(written);
  assert.equal(read.rooms[0]!.messages[0]!.files![0]!.name, 'Deck.maxslides');
  assert.equal(read.documents![0]!.versions[0]!.file.name, 'Deck.maxslides');
});

test('the pictures of a document go away with it and never before', () => {
  const file = { id: id(3), name: 'Deck.maxslides', size: 3 };
  const before = addDocument(createWorkspace(), {
    id: 'doc',
    title: 'Deck',
    roomId: '',
    file,
    images: [id(4)],
  });
  const read = parseWorkspace(JSON.parse(JSON.stringify(before)));
  assert.deepEqual(read.documents![0]!.images, [id(4)]);
  assert.deepEqual(droppedFiles(before, { ...before, rooms: [...before.rooms] }), []);
  assert.deepEqual(droppedFiles(before, deleteDocument(before, 'doc')), [id(3), id(4)]);
});

test('a rewritten deck keeps the pictures of the old one that it names', () => {
  const ops = '[{"op":"add","page":1,"item":{"type":"image","file":"picture-1","width":200}}]';
  assert.equal(writtenScene('slides', ops)!.skipped.length, 1);
  const before = writtenScene('slides', '[]')!.scene;
  before.pages[0]!.items.push({
    id: 'i1',
    type: 'image',
    file: 'picture-1',
    x: 0,
    y: 0,
    width: 300,
    height: 100,
    rotation: 0,
    ratio: 3,
  } as (typeof before.pages)[number]['items'][number]);
  const made = writtenScene('slides', ops, undefined, before)!;
  assert.deepEqual(made.skipped, []);
  const [picture] = made.scene.pages[0]!.items;
  assert.equal(picture?.type === 'image' && picture.file, 'picture-1');
  assert.equal(picture?.type === 'image' && picture.ratio, 3);
});

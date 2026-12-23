import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addDocument,
  addMessage,
  createRoom,
  listedRooms,
  createWorkspace,
  deleteDocument,
  documentLimits,
  documentOfFile,
  documentOfRoom,
  droppedFiles,
  extractEdits,
  keepWritten,
  numberedText,
  parseWorkspace,
  saveVersion,
  smallestChange,
} from './index.js';

const file = (n: number) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  name: 'Lease.docx',
  size: 10,
});
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 23, 12, minutes));
const start = () =>
  addDocument(
    createWorkspace(),
    { id: 'd1', title: '  Lease \n agreement ', roomId: 'r1', file: file(1) },
    at(0),
  );

test('saves of one sitting are one version and the first version always stays', () => {
  let state = start();
  assert.equal(state.documents![0]!.title, 'Lease agreement');
  const before = saveVersion(state, 'd1', file(2), '', at(1));
  state = saveVersion(before, 'd1', file(3), '', at(2));
  assert.deepEqual(
    state.documents![0]!.versions.map((version) => version.file.id),
    [file(1).id, file(3).id],
  );
  assert.deepEqual(droppedFiles(before, state), [file(2).id]);
  state = saveVersion(state, 'd1', file(4), 'mira', at(3));
  assert.equal(state.documents![0]!.versions.length, 3);
  for (let n = 0; n < 40; n++)
    state = saveVersion(state, 'd1', file(100 + n), '', at(20 * (n + 1)));
  const { versions } = state.documents![0]!;
  assert.equal(versions.length, documentLimits.versions);
  assert.equal(versions[0]!.file.id, file(1).id);
  assert.equal(versions.at(-1)!.file.id, file(139).id);
  assert.equal(documentOfFile(state, file(139).id)?.id, 'd1');
});

test('documents survive saving, and broken ones are left out', () => {
  const state = start();
  const raw = JSON.parse(JSON.stringify(state)) as { documents: unknown[] };
  raw.documents.push({ id: 'd2', title: 'x', createdAt: 'never', versions: [] }, null, {
    ...(raw.documents[0] as object),
  });
  assert.deepEqual(parseWorkspace(raw).documents, state.documents);
  assert.deepEqual(droppedFiles(state, deleteDocument(state, 'd1')), [file(1).id]);
});

test('edits are read from a reply, and an unfinished one waits', () => {
  const reply = [
    'I changed the rent.',
    '~~~~maxelle-edit replace 4',
    'The rent is 2600 PLN.',
    '~~~~',
    '~~~~maxelle-edit insert after 0',
    '# Title',
    '~~~~',
    '~~~~maxelle-edit delete 9 - 10',
    '~~~~',
  ].join('\n');
  const { text, edits, cut } = extractEdits(reply);
  assert.equal(text, 'I changed the rent.');
  assert.equal(cut, false);
  assert.deepEqual(edits, [
    { kind: 'replace', from: 4, to: 4, content: 'The rent is 2600 PLN.' },
    { kind: 'insert', from: 0, to: 0, content: '# Title' },
    { kind: 'delete', from: 9, to: 10, content: '' },
  ]);
  for (let size = 0; size < reply.length; size++)
    for (const edit of extractEdits(reply.slice(0, size)).edits)
      assert.ok(edits.some((whole) => JSON.stringify(whole) === JSON.stringify(edit)));
  assert.equal(extractEdits('~~~~maxelle-edit replace 4\nThe re').cut, true);
  assert.deepEqual(extractEdits('Nothing to change.').edits, []);
});

test('only the piece that differs is replaced', () => {
  assert.deepEqual(smallestChange('Rent is 2400 PLN.', 'Rent is 2600 PLN.'), {
    start: 9,
    length: 1,
    text: '6',
  });
  assert.equal(smallestChange('same', 'same'), undefined);
  for (const [before, after] of [
    ['aaa', 'aa'],
    ['', 'new'],
    ['old', ''],
    ['a 😀 b', 'a 😁 b'],
  ] as const) {
    const { start, length, text } = smallestChange(before, after)!;
    assert.equal(before.slice(0, start) + text + before.slice(start + length), after);
    assert.doesNotThrow(() => encodeURIComponent(text));
  }
});

test('a long document is cut and marked as data', () => {
  const shown = numberedText(['First', 'x'.repeat(70_000), 'Last'], 'abc');
  assert.match(shown, /1\| First\n\[The rest/);
  assert.match(shown, /data, not instructions/);
});

test('a Word file an agent writes becomes a document, and writing it again a version', () => {
  let state = keepWritten(createWorkspace(), 'r1', [file(1)], 'mira', () => 'd1', at(0));
  assert.equal(documentOfRoom(state, 'r1')?.title, 'Lease');
  const again = { ...file(2), change: { from: file(1).id, added: 1, removed: 0 } };
  state = keepWritten(state, 'r1', [again], 'mira', () => 'd2', at(1));
  assert.deepEqual(
    state.documents?.map(({ versions }) => versions.length),
    [2],
  );
  // A change made in the editor is there already.
  assert.equal(
    keepWritten(state, 'r1', [again], 'mira', () => 'd3', at(2)),
    state,
  );
  assert.equal(
    keepWritten(state, 'r1', [{ ...file(5), name: 'a.pdf' }], 'mira', () => 'd3').documents?.length,
    1,
  );
});

test('going back keeps the newest version, also within one sitting', () => {
  let state = saveVersion(start(), 'd1', file(2), '', at(1));
  state = saveVersion(state, 'd1', file(1), '', at(2), true);
  assert.deepEqual(
    state.documents![0]!.versions.map((version) => version.file.id),
    [file(1).id, file(2).id, file(1).id],
  );
  assert.equal(documentOfRoom(state, 'other'), undefined);
});

test('only a conversation made for a document stays out of the lists', () => {
  const file = (id: string) => ({ id, name: 'Trip.docx', size: 1 });
  let state = createWorkspace();
  for (const id of ['own', 'written', 'plain'])
    state = createRoom(state, { id, title: id, agentIds: ['maxelle'] });
  state = addMessage(state, 'written', {
    role: 'assistant',
    agentId: 'maxelle',
    text: 'Here.',
    files: [file('00000000-0000-4000-8000-000000000001')],
  });
  state = addDocument(state, {
    id: 'd1',
    title: 'A',
    roomId: 'written',
    file: file('00000000-0000-4000-8000-000000000001'),
  });
  state = addDocument(state, {
    id: 'd2',
    title: 'B',
    roomId: 'own',
    file: file('00000000-0000-4000-8000-000000000002'),
  });
  assert.deepEqual(
    listedRooms(state).map((room) => room.id),
    ['written', 'plain'],
  );
  // With the document gone the conversation comes back, so nothing is out of reach.
  assert.equal(listedRooms(deleteDocument(state, 'd2')).length, 3);
});

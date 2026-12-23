import test from 'node:test';
import assert from 'node:assert/strict';
import { addDocument, createWorkspace, trashDocument } from '@maxelle/core';
import {
  DocumentSync,
  type DocumentPass,
  type DocumentSyncHost,
  type DocumentSyncRequest,
} from './document-sync.js';

const file = { id: '00000000-0000-0000-0000-000000000001', name: 'a.md', size: 1 };
const answer: DocumentPass = {
  ticket: 't',
  changes: [],
  problems: [],
  conflicts: [],
  deleted: ['gone'],
  edited: [],
  missing: [],
  confirm: { here: [], elsewhere: [] },
  used: 1,
  space: 10,
  more: false,
};

function setup(patch: Partial<DocumentPass> = {}, applies = true) {
  const box = {
    requests: [] as DocumentSyncRequest[],
    kept: [] as boolean[],
    done: 0,
  };
  let state = addDocument(createWorkspace(), { id: 'a', title: 'A', roomId: '', file });
  state = addDocument(state, { id: 'gone', title: 'Gone', roomId: '', file });
  state = trashDocument(state, 'gone');
  const host: DocumentSyncHost = {
    current: () => state,
    on: () => true,
    visible: () => true,
    run: (request) => {
      box.requests.push(request);
      return Promise.resolve({ ...answer, ...patch });
    },
    keep: (_, applied) => Promise.resolve(void box.kept.push(applied)),
    apply: () => Promise.resolve(applies),
    done: () => Promise.resolve(void box.done++),
    changed: () => {},
  };
  return { sync: new DocumentSync(host), box };
}

test('a pass sends the documents and the acts, and keeps what was applied', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sync, box } = setup();
  await sync.run(true);
  const [request] = box.requests;
  assert.deepEqual(
    [request!.documents.map((d) => d.id), request!.deleted, request!.holds],
    [['a'], ['gone'], [file.id]],
  );
  assert.deepEqual([box.kept, box.done, sync.view.synced.has('a')], [[true], 1, true]);
});

test('changes that have to wait are not kept, and answers are sent again', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sync, box } = setup({ changes: [{ kind: 'rename', id: 'a', title: 'B' }] }, false);
  await sync.answer(['x'], []);
  await sync.run(false);
  assert.deepEqual(box.kept, [false, false]);
  assert.equal(box.done, 0);
  assert.deepEqual(box.requests[1]!.answers.remove, ['x']);
});

test('only one pass runs at a time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sync, box } = setup();
  await Promise.all([sync.run(false), sync.run(false)]);
  assert.equal(box.requests.length, 1);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkspace, setProfile, type Workspace } from '@maxelle/core';
import type { SavedWorkspace, Revision } from '../bridge/platform.js';
import { WorkspaceStore } from './workspace-store.js';

const rename = (name: string) => (state: Workspace) => setProfile(state, { name });
function noConflict(): never {
  throw new Error('Unexpected revision conflict');
}
function deferred<T>() {
  let resolve: (value: T) => void = () => {
    throw new Error('Deferred not initialized');
  };
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('serial saves use the prior committed state and revision; pending changes stay private', async () => {
  const entered = deferred<void>(),
    gate = deferred<Revision>();
  const revisions: number[] = [];
  const store = new WorkspaceStore({
    loadWorkspace: async () => ({ workspace: createWorkspace(), revision: 6 }),
    saveWorkspace: async (_next, revision) => {
      revisions.push(revision);
      if (revisions.length === 1) {
        entered.resolve();
        return gate.promise;
      }
      return { revision: revision + 1 };
    },
  });
  await store.load();
  const first = store.update(rename('Alex'), noConflict);
  const second = store.update(
    (s) => setProfile(s, { about: `Notes for ${s.profile.name}` }),
    noConflict,
  );
  await entered.promise;
  assert.deepEqual(revisions, [6]);
  assert.equal(store.current.profile.name, '');
  gate.resolve({ revision: 7 });
  await Promise.all([first, second]);
  assert.deepEqual(revisions, [6, 7]);
  assert.deepEqual(store.current.profile, { name: 'Alex', about: 'Notes for Alex' });
  await store.update((s) => s, noConflict);
  assert.deepEqual(revisions, [6, 7]);
});

test('a storage failure is visible to the caller, leaves no local edit, and can be retried', async () => {
  const revisions: number[] = [];
  const store = new WorkspaceStore({
    loadWorkspace: async () => ({ workspace: null, revision: 0 }),
    saveWorkspace: async (_state, revision) => {
      revisions.push(revision);
      if (revisions.length === 1) throw new Error('Disk is full');
      return { revision: 1 };
    },
  });
  await store.load();
  await assert.rejects(store.update(rename('Alex'), noConflict), /Disk is full/);
  assert.equal(store.current.profile.name, '');
  assert.equal(store.conflicted, false);
  await store.update(rename('Retry'), noConflict);
  assert.deepEqual(revisions, [0, 0]);
  assert.equal(store.current.profile.name, 'Retry');
});

test('a conflict blocks queued writes until a successful reload and uses the new revision', async () => {
  let remote: SavedWorkspace = { workspace: createWorkspace(), revision: 1 };
  let saveCalls = 0,
    conflicts = 0,
    denyRead = false,
    blockedChangeCalled = false;
  const store = new WorkspaceStore({
    loadWorkspace: async () => {
      if (denyRead) throw Error('Read failed');
      return remote;
    },
    saveWorkspace: async (next, revision) => {
      saveCalls++;
      if (revision !== remote.revision) throw Error('revision_conflict');
      remote = { workspace: next, revision: revision + 1 };
      return { revision: remote.revision };
    },
  });
  await store.load();
  remote = { workspace: rename('Newer')(createWorkspace()), revision: 2 };
  const failed = store.update(rename('Stale'), () => {
    conflicts++;
  });
  const blocked = store.update(
    (s) => {
      blockedChangeCalled = true;
      return rename('Discard')(s);
    },
    () => {
      conflicts++;
    },
  );
  await Promise.all([
    assert.rejects(failed, /revision_conflict/),
    assert.rejects(blocked, /Reload/),
  ]);
  assert.equal(saveCalls, 1);
  assert.equal(conflicts, 1);
  assert.equal(blockedChangeCalled, false);
  assert.equal(store.conflicted, true);
  denyRead = true;
  await assert.rejects(store.load(), /Read failed/);
  assert.equal(store.conflicted, true);
  denyRead = false;
  await store.load();
  assert.equal(store.conflicted, false);
  assert.equal(store.current.profile.name, 'Newer');
  await store.update((s) => setProfile(s, { about: s.profile.name }), noConflict);
  assert.equal(remote.revision, 3);
  assert.equal(store.current.profile.about, 'Newer');
});

test('reload waits for an in-flight write and cannot overwrite a later edit with an older snapshot', async () => {
  let remote: SavedWorkspace = { workspace: null, revision: 0 };
  let reads = 0;
  const entered = deferred<void>(),
    gate = deferred<void>();
  const store = new WorkspaceStore({
    loadWorkspace: async () => {
      reads++;
      return remote;
    },
    saveWorkspace: async (next, revision) => {
      if (revision === 0) {
        entered.resolve();
        await gate.promise;
      }
      assert.equal(revision, remote.revision);
      remote = { workspace: next, revision: revision + 1 };
      return { revision: remote.revision };
    },
  });
  await store.load();
  const write = store.update(rename('First'), noConflict);
  await entered.promise;
  const reload = store.load();
  const later = store.update((s) => setProfile(s, { about: s.profile.name }), noConflict);
  assert.equal(reads, 1);
  gate.resolve();
  await Promise.all([write, reload, later]);
  assert.equal(reads, 2);
  assert.equal(remote.revision, 2);
  assert.deepEqual(store.current.profile, { name: 'First', about: 'First' });
});

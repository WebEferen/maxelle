import test from 'node:test';
import assert from 'node:assert/strict';
import { addTask, createWorkspace, type Workspace } from '@maxelle/core';
import type { CloudAccount } from '../bridge/platform.js';
import { CloudSync, type CloudHost } from './cloud-sync.js';

const on: CloudAccount = { state: 'on', label: 'ann', error: '', keys: true, plan: 'basic' };
const later = { settle: 1e6, every: 1e6, poll: 1 };

function setup(patch: Partial<CloudHost> = {}) {
  const box = { workspace: createWorkspace(), kept: [] as string[], syncs: 0 };
  const sync = new CloudSync(
    {
      status: () => Promise.resolve(on),
      step: () =>
        Promise.resolve({ state: 'off', label: '', error: '', keys: true, plan: 'basic' }),
      pay: () => Promise.resolve(on),
      enter: () => Promise.resolve(on),
      email: () => Promise.resolve(on),
      otp: () => Promise.resolve(on),
      sync: () => Promise.resolve({ ticket: 'ticket-' + ++box.syncs }),
      keep: (ticket) => Promise.resolve(void box.kept.push(ticket)),
      current: () => box.workspace,
      replace: (before, next) => {
        const same = box.workspace === before;
        if (same) box.workspace = next;
        return Promise.resolve(same);
      },
      changed: () => {},
      visible: () => true,
      lively: () => false,
      synced: () => {},
      ...patch,
    },
    later,
  );
  sync.view = { ...sync.view, ...on };
  return { sync, box };
}

test('a merge gives way to what the person typed meanwhile', async () => {
  let round = 0;
  const { sync, box } = setup({
    sync: (workspace: Workspace) => {
      if (++round === 1) box.workspace = addTask(box.workspace, { id: 'mine', title: 'Mine' });
      return Promise.resolve({
        ticket: 't' + round,
        workspace: addTask(workspace, { id: 'theirs', title: 'Theirs' }),
      });
    },
  });
  await sync.run(true);
  assert.deepEqual(box.workspace.tasks.map(({ id }) => id).sort(), ['mine', 'theirs']);
  assert.deepEqual(box.kept, ['t2']);
  await sync.act('leave');
});

test('a failure is shown, keeps the workspace and does not end the session', async () => {
  const { sync, box } = setup({
    sync: () => Promise.reject(new Error('Maxelle could not reach the sync service. (503)')),
  });
  const before = box.workspace;
  await sync.run(false);
  assert.equal(sync.view.state, 'on');
  assert.equal(sync.view.error, 'Maxelle could not reach the sync service.');
  assert.equal(box.workspace, before);
  await sync.act('leave');
});

test('nothing is sent while signed out', async () => {
  const { sync, box } = setup();
  sync.view = { ...sync.view, state: 'off' };
  await sync.run(true);
  assert.equal(box.syncs, 0);
});

test('only a finished exchange is announced, and another one may start from there', async () => {
  let works = false;
  let announced = 0;
  const { sync, box } = setup({
    sync: () => (works ? Promise.resolve({ ticket: 't' }) : Promise.reject(new Error('offline'))),
    synced: () => {
      if (++announced === 1) void sync.run(false);
    },
  });
  await sync.run(false);
  assert.equal(announced, 0);
  works = true;
  await sync.run(false);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(announced, 2);
  assert.equal(box.kept.length, 2);
  await sync.act('leave');
});

test('the sign-in with a code shows its failure and drops the address when it is gone', async () => {
  const off: CloudAccount = { state: 'off', label: '', error: '', keys: true, plan: 'basic' };
  const { sync } = setup({
    email: () => Promise.resolve({ ...off, mail: { email: 'a@b.pl', resendAt: 0 } }),
    otp: () => Promise.reject(new Error('That code is wrong or has expired. (400)')),
    step: () => Promise.resolve(off),
  });
  sync.view = { ...sync.view, ...off };
  await sync.email('a@b.pl');
  await sync.otp('000000');
  assert.equal(sync.view.error, 'That code is wrong or has expired.');
  assert.equal(sync.view.mail?.email, 'a@b.pl');
  await sync.act('cancel');
  assert.equal(sync.view.mail, undefined);
});

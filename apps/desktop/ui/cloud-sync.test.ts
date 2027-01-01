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
      password: () => Promise.resolve(on),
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

test('a sync the person asked for looks the plan up first, and a quiet one does not', async () => {
  const asked: string[] = [];
  let plan: CloudAccount['plan'] = 'basic';
  const { sync } = setup({
    status: () => Promise.resolve({ ...on, plan }),
    refresh: () => {
      asked.push('refresh');
      if (plan === 'basic') plan = 'ultimate';
      return Promise.resolve({ ...on, plan });
    },
    sync: () => {
      asked.push('sync');
      return Promise.resolve({ ticket: 't', plan });
    },
  });
  await sync.run(false);
  assert.deepEqual(asked, ['sync']);
  assert.equal(sync.view.plan, 'basic');
  asked.length = 0;
  await sync.run(true);
  assert.deepEqual(asked, ['refresh', 'sync']);
  assert.equal(sync.view.plan, 'ultimate');
  asked.length = 0;
  plan = 'premium';
  await sync.refresh();
  assert.deepEqual(asked, ['refresh']);
  assert.equal(sync.view.plan, 'premium');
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
  await sync.otp('000000', 'river-lamp-42');
  assert.equal(sync.view.error, 'That code is wrong or has expired.');
  assert.equal(sync.view.mail?.email, 'a@b.pl');
  await sync.act('cancel');
  assert.equal(sync.view.mail, undefined);
});

test('another device can ask for a round, at most one every three seconds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  const { sync, box } = setup({ visible: () => false });
  sync.nudge();
  t.mock.timers.tick(0);
  await settled();
  assert.equal(box.syncs, 1);
  sync.nudge();
  sync.nudge();
  t.mock.timers.tick(2999);
  await settled();
  assert.equal(box.syncs, 1);
  t.mock.timers.tick(1);
  await settled();
  assert.equal(box.syncs, 2);
  await sync.act('leave');
});

test('one that arrives during a round brings another one after it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  let rounds = 0;
  const { sync } = setup({
    sync: async () => {
      if (++rounds === 1) sync.nudge();
      return { ticket: 't' + rounds };
    },
  });
  await sync.run(false);
  t.mock.timers.tick(3000);
  await settled();
  assert.equal(rounds, 2);
  await sync.act('leave');
});

test('the host is asked while syncing is on, and no more after signing out', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10_000 });
  const settled = () => new Promise((resolve) => setImmediate(resolve));
  const asked: ((look: boolean) => void)[] = [];
  const { sync, box } = setup({ look: () => new Promise((resolve) => asked.push(resolve)) });
  await sync.start();
  assert.equal(asked.length, 1);
  t.mock.timers.tick(0);
  await settled();
  const before = box.syncs;
  asked[0]!(true);
  await settled();
  t.mock.timers.tick(3000);
  await settled();
  assert.equal(box.syncs, before + 1);
  assert.equal(asked.length, 2);
  await sync.act('leave');
  asked[1]!(false);
  await settled();
  t.mock.timers.tick(30_000);
  await settled();
  assert.equal(asked.length, 2);
});

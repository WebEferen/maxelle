import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addEvent,
  addTask,
  createWorkspace,
  setSettings,
  updateTask,
  type Workspace,
} from '@maxelle/core';
import { alarmLimit, alarms } from './reminders.js';
import { PhoneStore, type Storage } from './store.js';
import { chatRows, comingUp, dayLabel, headline, nextUp } from './views.js';
import { say } from './chat.js';

const now = new Date(2026, 0, 14, 9, 0);
const later = (hours: number) => new Date(now.getTime() + hours * 3_600_000).toISOString();

function planned(): Workspace {
  let workspace = setSettings(createWorkspace(), { notifications: true });
  workspace = addTask(workspace, {
    id: 't1',
    title: 'Order flowers',
    date: '2026-01-15',
    reminderAt: later(3),
  });
  return addEvent(workspace, {
    id: 'e1',
    title: 'Vet',
    date: '2026-01-14',
    start: '17:00',
    end: '17:30',
    reminderAt: later(2),
  });
}

test('reminders are planned soonest first, and titles can be hidden', () => {
  const workspace = planned();
  assert.deepEqual(
    alarms(workspace, now, false).map((item) => item.title),
    ['Vet', 'Order flowers'],
  );
  const hidden = alarms(workspace, now, true);
  assert.doesNotMatch(JSON.stringify(hidden.map(({ title, body }) => [title, body])), /Vet|flower/);
  assert.equal(alarms(setSettings(workspace, { notifications: false }), now, false).length, 0);
  assert.equal(alarms(updateTask(workspace, 't1', { done: true }), now, false).length, 1);
});

test('no more reminders are planned than iOS keeps', () => {
  let workspace = planned();
  for (let index = 0; index < 80; index++)
    workspace = addTask(workspace, { title: 'Task ' + index, reminderAt: later(index + 1) });
  assert.equal(alarms(workspace, now, false).length, alarmLimit);
});

test('lists put the next thing first and name days plainly', () => {
  const workspace = planned();
  assert.deepEqual(
    nextUp(workspace, now).map((item) => item.id),
    ['e1', 't1'],
  );
  assert.equal(comingUp(workspace, now)[0]?.recordId, 'e1');
  assert.equal(dayLabel('2026-01-15', now), 'Tomorrow');
  assert.equal(headline(createWorkspace(), now)[0], 'Hello.');
  const chats = say(workspace, '', 'Peonies for Mum').workspace;
  assert.equal(chatRows(chats, 'peonies').length, 1);
  assert.equal(chatRows(chats, 'roses').length, 0);
});

function disk(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  let fail = false;
  const storage: Storage = {
    read: async (key) => data.get(key) ?? null,
    async write(entries) {
      if (fail) throw new Error('full');
      for (const [key, value] of Object.entries(entries))
        if (value === null) data.delete(key);
        else data.set(key, value);
    },
  };
  return { data, storage, break: () => (fail = true) };
}

test('changes are saved in order and survive a reload', async () => {
  const { storage } = disk();
  const store = new PhoneStore(storage);
  await store.load();
  await Promise.all(
    ['a', 'b', 'c'].map((title) =>
      store.update((workspace) => addTask(workspace, { id: title, title })),
    ),
  );
  const again = new PhoneStore(storage);
  await again.load();
  assert.deepEqual(
    again.view.workspace.tasks.map((task) => task.id),
    ['a', 'b', 'c'],
  );
});

test('a failed save changes nothing, and unreadable data is never written over', async () => {
  const good = disk();
  const store = new PhoneStore(good.storage);
  await store.load();
  good.break();
  await assert.rejects(store.update((workspace) => addTask(workspace, { title: 'x' })));
  assert.equal(store.view.workspace.tasks.length, 0);

  const bad = disk({ workspace: '{broken' });
  const broken = new PhoneStore(bad.storage);
  await broken.load();
  assert.equal(broken.view.status, 'error');
  await assert.rejects(broken.update((workspace) => addTask(workspace, { title: 'x' })));
  assert.equal(bad.data.get('workspace'), '{broken');
});

test('a merged copy is refused when something changed meanwhile', async () => {
  const store = new PhoneStore(disk().storage);
  await store.load();
  const before = store.view.workspace;
  await store.update((workspace) => addTask(workspace, { title: 'typed meanwhile' }));
  assert.equal(await store.replace(before, createWorkspace()), false);
  assert.equal(store.view.workspace.tasks.length, 1);
});

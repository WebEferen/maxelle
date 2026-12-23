import type { Notice } from './notices.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '@maxelle/core';
import type { NotificationContent } from '../bridge/platform.js';
import { openFromNotification, threadsCommitted, type ThreadContext } from './threads.js';
import type { Page } from './types.js';

let focused = true;
Object.assign(globalThis, {
  document: { hasFocus: () => focused, querySelector: () => null },
});

function setup(page: Page, { muted = false, notifications = true } = {}) {
  let state = core.setSettings(core.createWorkspace(), { notifications });
  state = core.createRoom(state, { id: 'r1', title: 'Lisbon', agentIds: ['mira'] });
  state = core.setRoomMuted(state, 'r1', muted);
  const before = state;
  state = core.addMessage(state, 'r1', {
    id: 'a1',
    role: 'assistant',
    agentId: 'mira',
    text: 'Private reply text',
  });
  const toasts: Notice[] = [];
  const sent: NotificationContent[] = [];
  const opened: string[] = [];
  const badges: number[] = [];
  const ctx: ThreadContext = {
    ui: {
      native: true,
      page,
      roomId: 'r1',
      selected: 'mira',
      crew: 'mira',
      speaker: 'mira',
      day: '2026-12-22',
      calendarView: 'day',
      showDone: false,
      drafts: new Map(),
      busy: new Map(),
      stoppable: new Map(),
      errors: new Map(),
      questions: new Map(),
      hasKey: false,
      source: null,
    },
    getState: () => state,
    commit: async (reduce) => {
      state = reduce(state);
    },
    modal: () => {},
    close: () => {},
    notice: () => {},
    replied: (reply) => void toasts.push(reply),
    notify: async (content) => sent.push(content),
    badge: async (count) => badges.push(count),
    informs: () => state.settings.notifications,
    render: () => {},
    go: () => {},
    openRoom: (id) => opened.push(id),
  };
  const run = () => threadsCommitted(ctx, before, state);
  return { ctx, run, toasts, sent, opened, badges, unread: () => core.unreadCount(state.rooms[0]) };
}

test('a reply outside the current view shows its first words in the app and keeps them out of the notification', () => {
  focused = true;
  const { run, toasts, sent, unread } = setup('calendar');
  run();
  assert.deepEqual(toasts, [
    {
      kind: 'reply',
      text: 'Private reply text',
      openId: 'r1',
      from: { agentId: 'mira', name: 'Mira', title: 'Lisbon' },
    },
  ]);
  assert.deepEqual(sent, [{ reminderId: 'room:r1:a1', title: 'Mira', body: 'Lisbon' }]);
  assert.equal(unread(), 1);
});

test('a reply in the open, focused room is read and stays quiet', () => {
  focused = true;
  const { run, toasts, sent, unread } = setup('room');
  run();
  assert.equal(unread(), 0);
  assert.equal(toasts.length + sent.length, 0);
});

test('an open room in an unfocused window stays unread and notifies', () => {
  focused = false;
  const { run, sent, unread } = setup('room');
  run();
  assert.equal(unread(), 1);
  assert.equal(sent.length, 1);
});

test('muted rooms send nothing and the setting controls only the system notification', () => {
  focused = true;
  const muted = setup('tasks', { muted: true });
  muted.run();
  assert.equal(muted.toasts.length + muted.sent.length, 0);
  assert.equal(muted.unread(), 1);
  const off = setup('tasks', { notifications: false });
  off.run();
  assert.equal(off.toasts.length, 1);
  assert.equal(off.sent.length, 0);
});

test('a notification click opens only an existing conversation', () => {
  const { ctx, opened } = setup('team');
  openFromNotification(ctx, 'task:r1:2026-12-22T09:00:00.000Z');
  openFromNotification(ctx, 'room:gone:a1');
  openFromNotification(ctx, 'room:r1:a1');
  assert.deepEqual(opened, ['r1']);
});

test('the app icon counts conversations that wait, and only when wanted', () => {
  focused = false;
  const first = setup('tasks');
  first.run();
  first.run();
  assert.deepEqual(first.badges, [1]);
  const muted = setup('tasks', { muted: true });
  muted.run();
  assert.deepEqual(muted.badges, [0]);
  const off = setup('tasks', { notifications: false });
  off.run();
  assert.deepEqual(off.badges, []);
});

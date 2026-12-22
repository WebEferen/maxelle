import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from './index.js';

const at = (minute: number) => `2026-12-22T09:${String(minute).padStart(2, '0')}:00.000Z`;

function workspace(): core.Workspace {
  let state = core.setProfile(core.createWorkspace(), { name: 'Alex' });
  for (const id of ['r1', 'r2'])
    state = core.createRoom(state, { id, title: id, agentIds: ['maxelle'], createdAt: at(0) });
  state = core.addMessage(state, 'r1', {
    id: 'm1',
    role: 'user',
    text: 'Book it',
    createdAt: at(1),
  });
  return core.addTask(state, {
    id: 't1',
    title: 'Book',
    source: { roomId: 'r1', messageId: 'm1' },
  });
}

const reply = (state: core.Workspace, id: string, minute: number) =>
  core.addMessage(state, 'r1', {
    id,
    role: 'assistant',
    agentId: 'maxelle',
    text: 'Done',
    createdAt: at(minute),
  });

const room = (state: core.Workspace, id = 'r1') => {
  const found = state.rooms.find((item) => item.id === id);
  assert.ok(found);
  return found;
};

const reload = (state: core.Workspace) => core.parseWorkspace(JSON.parse(JSON.stringify(state)));

test('groups can be created, filled, renamed and deleted while keeping conversations', () => {
  let state = core.createRoomGroup(workspace(), { id: 'g1', name: ' Trips ' });
  state = core.moveRoom(state, 'r1', 'g1');
  state = core.renameRoomGroup(state, 'g1', 'Travel');
  assert.equal(state.roomGroups?.[0].name, 'Travel');
  assert.equal(room(state).groupId, 'g1');
  assert.deepEqual(reload(state), state);
  assert.equal('groupId' in room(core.moveRoom(state, 'r1', '')), false);
  const kept = core.deleteRoomGroup(state, 'g1');
  assert.deepEqual(kept.roomGroups, []);
  assert.equal(kept.rooms.length, 2);
  assert.equal('groupId' in room(kept), false);
  assert.deepEqual(kept.tasks[0].source, { roomId: 'r1', messageId: 'm1' });
  reload(kept);
});

test('deleting a group with its conversations keeps their tasks without a source', () => {
  let state = core.createRoomGroup(workspace(), { id: 'g1', name: 'Trips' });
  state = core.moveRoom(state, 'r1', 'g1');
  const next = core.deleteRoomGroup(state, 'g1', { deleteRooms: true });
  assert.deepEqual(
    next.rooms.map((item) => item.id),
    ['r2'],
  );
  assert.equal(next.tasks[0].source, null);
  reload(next);
});

test('rename and delete change one conversation and detach its task sources', () => {
  const renamed = core.renameRoom(workspace(), 'r1', '  Lisbon  ');
  assert.equal(room(renamed).title, 'Lisbon');
  assert.throws(() => core.renameRoom(renamed, 'r1', '   '), /Enter a value/);
  assert.throws(() => core.renameRoom(renamed, 'r1', 'x'.repeat(181)), /180/);
  const deleted = core.deleteRoom(renamed, 'r1');
  assert.equal(deleted.rooms.length, 1);
  assert.equal(deleted.tasks.length, 1);
  assert.equal(deleted.tasks[0].source, null);
  reload(deleted);
});

test('thread reducers reject unknown rooms and groups', () => {
  const state = workspace();
  assert.throws(() => core.deleteRoom(state, 'nope'), /Conversation not found/);
  assert.throws(() => core.moveRoom(state, 'r1', 'nope'), /Group not found/);
  assert.throws(() => core.deleteRoomGroup(state, 'nope'), /Group not found/);
  assert.throws(() => core.createRoomGroup(state, { id: 'g', name: ' ' }), /Enter a value/);
  const grouped = core.createRoomGroup(state, { id: 'g', name: 'A' });
  assert.throws(() => core.createRoomGroup(grouped, { id: 'g', name: 'B' }), /already in use/);
});

test('a reply is unread until the room is read, and muting keeps the count', () => {
  const before = workspace();
  assert.equal(core.unreadCount(room(before)), 0);
  let state = reply(before, 'a1', 2);
  state = reply(state, 'a2', 3);
  assert.equal(core.unreadCount(room(state)), 2);
  state = core.setRoomMuted(state, 'r1', true);
  assert.equal(core.unreadCount(room(state)), 2);
  assert.equal(room(state).muted, true);
  const read = core.markRoomRead(state, 'r1', new Date(at(4)));
  assert.equal(core.unreadCount(room(read)), 0);
  assert.equal(core.markRoomRead(read, 'r1'), read);
  assert.equal(core.unreadCount(room(reply(read, 'a3', 5))), 1);
  reload(read);
});

test('marking read covers replies stamped later than the local clock', () => {
  const state = core.markRoomRead(reply(workspace(), 'a1', 30), 'r1', new Date(at(2)));
  assert.equal(core.unreadCount(room(state)), 0);
});

test('an older workspace loads without thread fields and shows nothing unread', () => {
  const old = JSON.parse(JSON.stringify(reply(workspace(), 'a1', 2))) as core.Workspace;
  delete old.roomGroups;
  delete old.rooms[0].readAt;
  const loaded = core.parseWorkspace(old);
  assert.equal('roomGroups' in loaded, false);
  assert.equal('readAt' in loaded.rooms[0], false);
  assert.equal(core.unreadCount(loaded.rooms[0]), 0);
  assert.equal(core.unreadCount(room(reply(loaded, 'a2', 3))), 1);
});

test('the decoder rejects malformed thread fields', () => {
  const state = core.createRoomGroup(workspace(), { id: 'g1', name: 'Trips' });
  const broken = (change: (copy: core.Workspace) => void) => {
    const copy = structuredClone(state);
    change(copy);
    assert.throws(() => core.parseWorkspace(copy), /Invalid workspace field/);
  };
  broken((copy) => (copy.rooms[0].groupId = 'missing'));
  broken((copy) => (copy.rooms[0].readAt = 'yesterday'));
  broken((copy) => Object.assign(copy.rooms[0], { muted: 'yes' }));
  broken((copy) => (copy.roomGroups = [...state.roomGroups!, ...state.roomGroups!]));
  broken((copy) => (copy.roomGroups![0].name = ' '));
});

test('deleting a room also erases what the assistant learned from it', () => {
  let state = core.setRoutineSources(core.createWorkspace(), true, ['calendar', 'threads']);
  state = core.createRoom(state, { id: 'gone', agentIds: ['mira'] });
  const before = state;
  state = core.addMessage(state, 'gone', { id: 'said', role: 'user', text: 'Private' });
  state = core.observeActivity(before, state);
  state = core.saveMemory(state, {
    id: 'note',
    text: 'Room note',
    scope: { kind: 'room', id: 'gone' },
  });
  assert.equal(core.assistantOf(state).activity.length, 1);
  const { activity, memory } = core.assistantOf(core.deleteRoom(state, 'gone'));
  assert.deepEqual([activity, memory], [[], []]);
});

test('a pinned conversation stays pinned after a restart', () => {
  let state = core.createRoom(core.createWorkspace(), {
    id: 'p1',
    title: 'Lisbon',
    agentIds: ['mira'],
  });
  state = core.setRoomPinned(state, 'p1', true);
  assert.equal(core.parseWorkspace(JSON.parse(JSON.stringify(state))).rooms[0].pinned, true);
  assert.equal(core.setRoomPinned(state, 'p1', false).rooms[0].pinned, false);
  assert.throws(() => core.setRoomPinned(state, 'nope', true), /not found/);
});

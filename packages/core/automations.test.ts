import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from './index.js';

// 2026-12-22 is a Tuesday.
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute);
const input = {
  id: 'auto-1',
  title: 'Morning plan',
  agentId: 'mira',
  instruction: 'Plan my day.',
  days: [1, 2, 3, 4, 5],
  time: '08:00',
};
const ids = (state: core.Workspace, now: Date) =>
  core.dueAutomations(state, now).map((item) => item.id);

test('a run is due once a day, on chosen days, also when the app opens late', () => {
  let state = core.saveAutomation(core.createWorkspace(), input, at(21, 20));
  assert.deepEqual(ids(state, at(22, 7, 59)), []);
  assert.deepEqual(ids(state, at(22, 8)), ['auto-1']);
  assert.deepEqual(ids(state, at(22, 15)), ['auto-1']);
  state = core.startAutomation(state, 'auto-1', {
    roomId: 'room-1',
    scheduled: true,
    now: at(22, 15),
  });
  assert.deepEqual(ids(state, at(22, 16)), []);
  assert.deepEqual(ids(state, at(23, 8)), ['auto-1']);
  assert.deepEqual(ids(state, at(26, 9)), [], 'Saturday is not selected');
});

test('saving or switching on after the hour waits for the next day', () => {
  let state = core.saveAutomation(core.createWorkspace(), input, at(22, 14));
  assert.deepEqual(ids(state, at(22, 14, 1)), []);
  assert.deepEqual(core.nextRun(state.automations![0], at(22, 14)), at(23, 8));
  state = core.enableAutomation(state, 'auto-1', false, at(22, 15));
  assert.deepEqual(ids(state, at(23, 9)), []);
  assert.equal(core.nextRun(state.automations![0], at(22, 15)), undefined);
  state = core.enableAutomation(state, 'auto-1', true, at(23, 9));
  assert.deepEqual(ids(state, at(23, 10)), []);
});

test('runs share one conversation, follow a changed agent and survive its deletion', () => {
  const run = (state: core.Workspace, roomId: string) =>
    core.startAutomation(state, 'auto-1', { roomId, scheduled: false, now: at(22, 9) });
  let state = run(core.saveAutomation(core.createWorkspace(), input, at(21, 9)), 'room-1');
  assert.equal(state.automations![0].lastRun, '', 'a run by hand leaves the schedule alone');
  state = core.saveAutomation(state, { ...input, agentId: 'niko' }, at(21, 10));
  state = run(state, 'room-2');
  assert.equal(state.rooms.length, 1);
  assert.deepEqual(state.rooms[0].agentIds, ['mira', 'niko']);
  assert.equal(state.rooms[0].messages.length, 2);
  state = run(core.deleteRoom(state, 'room-1'), 'room-3');
  assert.deepEqual(
    state.rooms.map((room) => room.id),
    ['room-3'],
  );
  assert.deepEqual(core.parseWorkspace(JSON.parse(JSON.stringify(state))), state);
});

test('scheduled messages are not taken for the person’s own habits', () => {
  const before = core.setRoutineSources(
    core.saveAutomation(core.createWorkspace(), input, at(21, 9)),
    true,
    ['threads'],
  );
  const after = core.startAutomation(before, 'auto-1', { roomId: 'r', scheduled: true });
  assert.equal(core.observeActivity(before, after), after);
});

test('incomplete or foreign settings are refused', () => {
  const state = core.createWorkspace();
  for (const patch of [{ days: [] }, { time: '25:00' }, { agentId: 'nobody' }, { title: ' ' }])
    assert.throws(() => core.saveAutomation(state, { ...input, ...patch }));
  const saved = JSON.parse(JSON.stringify(core.saveAutomation(state, input)));
  saved.automations[0].agentId = 'nobody';
  assert.throws(() => core.parseWorkspace(saved));
});

test('an automation runs on one computer, and can move to another', () => {
  const home = { id: 'home', name: 'Home' };
  const work = { id: 'work', name: 'Work' };
  const early = new Date(2026, 11, 21, 7);
  const later = new Date(2026, 11, 21, 9);
  let state = core.saveAutomation(
    core.createWorkspace(),
    { id: 'a', title: 'News', agentId: 'maxelle', instruction: 'Read', days: [1], time: '08:00' },
    early,
  );
  assert.equal(core.dueAutomations(state, later, 'home').length, 1);
  state = core.claimAutomations(state, home);
  assert.equal(core.claimAutomations(state, work), state);
  assert.equal(core.dueAutomations(state, later, 'work').length, 0);
  assert.equal(core.dueAutomations(state, later).length, 0);
  const edited = core.saveAutomation(state, { ...state.automations![0]!, title: 'Papers' }, early);
  assert.deepEqual(edited.automations![0]!.runsOn, home);
  state = core.moveAutomation(edited, 'a', work, early);
  assert.equal(core.dueAutomations(state, later, 'work').length, 1);
  assert.deepEqual(core.parseWorkspace(JSON.parse(JSON.stringify(state))), state);
});

test('what runs in the cloud has a next time, and comes back when the cloud may not work', () => {
  const home = { id: 'home', name: 'Home' };
  const cloud = { id: 'cloud-1', name: 'Maxelle in the cloud' };
  const early = new Date(2026, 11, 21, 7);
  const made = core.saveAutomation(core.createWorkspace(), { ...input, id: 'a' }, early);
  const moved = core.moveAutomation(made, 'a', cloud, early);
  assert.equal(core.nextRunOn(moved, 'home', early), undefined);
  assert.ok(core.nextRunOn(moved, 'cloud-1', early)! > early.toISOString());
  assert.equal(core.claimAutomations(moved, home), moved);
  assert.deepEqual(core.claimAutomations(moved, home, true).automations![0]!.runsOn, home);
});

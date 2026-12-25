import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addEvent,
  addTask,
  createRoom,
  createWorkspace,
  addMessage,
  recordPlace,
  removePlace,
  setPlaceOf,
  setSettings,
  updateTask,
  type Workspace,
} from '../../../../packages/core/index.js';
import { replyContext } from './chat.js';
import { permissionList, type Access } from './permissions.js';
import {
  createPlaces,
  directions,
  placeLimit,
  placeReminders,
  radiusFor,
  type PlaceAlarm,
  type PlacesPlatform,
} from './places.js';
import { alarmLimit } from './reminders.js';

/** Point Nemo, the spot in the ocean farthest from anyone. */
const point = { latitude: -48.876667, longitude: -123.393333, radius: 200 };
const now = new Date('2030-05-06T09:00:00');

function withTasks(count: number, start = createWorkspace()): Workspace {
  let state = setSettings(start, { notifications: true });
  for (let n = 0; n < count; n++) {
    const id = `t${String(n).padStart(2, '0')}`;
    state = addTask(state, {
      id,
      title: 'Task ' + id,
      date: `2030-05-${String(31 - n).padStart(2, '0')}`,
    });
    state = setPlaceOf(state, 'task', id, { name: 'Shop', remind: 'arrive' }, now);
  }
  return state;
}

function phone(start: Workspace) {
  const watched = new Map<string, PlaceAlarm>();
  let saved: string | null = null;
  let adds = 0;
  let location: Access = 'on';
  const platform: PlacesPlatform = {
    system: 'ios',
    reminds: true,
    vault: {
      read: async () => saved,
      write: async (value) => void (saved = value),
      erase: async () => void (saved = null),
    },
    permission: async () => location,
    ask: async () => true,
    here: async () => ({ ...point, accuracy: 20 }),
    find: async () => undefined,
    pending: async () => [...watched.keys()],
    add: async (alarm) => {
      adds++;
      watched.set(alarm.id, alarm);
    },
    cancel: async (ids) => void ids.forEach((id) => watched.delete(id)),
    open: async () => {},
  };
  const store = {
    view: { status: 'ready', workspace: start },
    async update(change: (workspace: Workspace) => Workspace) {
      store.view = { status: 'ready', workspace: change(store.view.workspace) };
    },
  };
  let hidden = false;
  return {
    watched,
    store,
    platform,
    places: createPlaces(
      platform,
      store,
      () => hidden,
      () => now,
    ),
    hide: (on: boolean) => (hidden = on),
    allow: (access: Access) => (location = access),
    saved: () => saved,
    adds: () => adds,
  };
}
const shop = (state: Workspace) => state.places![0]!.id;

test('timed reminders and places fit together in what iOS keeps', () => {
  assert.equal(alarmLimit, 44);
  assert.equal(placeLimit, 15);
  assert.ok(alarmLimit + placeLimit < 64);
});

test('the soonest fifteen are watched, and those without a date come last', async () => {
  const state = addTask(withTasks(20), { id: 'someday', title: 'Someday' });
  const all = setPlaceOf(state, 'task', 'someday', { name: 'Shop', remind: 'arrive' }, now);
  const { places, watched, store, platform } = phone(all);
  await places.setPoint(shop(all), point);
  assert.equal(watched.size, placeLimit);
  assert.equal(places.snapshot().waiting, 6);
  assert.ok(watched.has('place:task:t19'), 'the one due first');
  assert.ok(!watched.has('place:task:t00'), 'due last');
  assert.ok(!watched.has('place:task:someday'));
  // Done on another device: the next sync takes its place and lets the next one in.
  await store.update((current) => updateTask(current, 't19', { done: true }));
  await places.replan();
  assert.ok(!(await platform.pending()).includes('place:task:t19'));
  assert.equal(watched.size, placeLimit);
});

test('a delivered reminder stays delivered until the choice changes', async () => {
  const { places, watched, store, adds, hide, saved } = phone(withTasks(1));
  await places.setPoint(shop(store.view.workspace), point);
  await places.replan();
  assert.equal(adds(), 1);
  watched.clear();
  await places.replan();
  hide(true);
  await places.replan();
  assert.equal(adds(), 1);
  await store.update((current) => setPlaceOf(current, 'task', 't00', { name: 'Shop' }, now));
  await places.replan();
  await store.update((current) =>
    setPlaceOf(current, 'task', 't00', { name: 'Shop', remind: 'leave' }, now),
  );
  await places.replan();
  assert.equal(watched.get('place:task:t00')?.on, 'leave');
  assert.equal(watched.get('place:task:t00')?.title, 'Reminder');
  assert.doesNotMatch(watched.get('place:task:t00')!.body, /Shop/);
  assert.match(saved()!, /48\.87/);
  assert.doesNotMatch(JSON.stringify(store.view.workspace), /48\.87|123\.39/);
});

test('nothing is watched without permission or with reminders off', async () => {
  const { places, watched, store, allow } = phone(withTasks(1));
  allow('ask');
  await places.setPoint(shop(store.view.workspace), point);
  assert.equal(watched.size, 0);
  allow('on');
  await places.replan();
  assert.equal(watched.size, 1);
  await store.update((current) => setSettings(current, { notifications: false }));
  await places.replan();
  assert.equal(watched.size, 0);
});

test('a deleted place takes its point, its area and its notification along', async () => {
  for (const elsewhere of [false, true]) {
    const { places, watched, store, saved } = phone(withTasks(2));
    const id = shop(store.view.workspace);
    await places.setPoint(id, point);
    assert.equal(watched.size, 2);
    if (elsewhere) {
      await store.update((current) => removePlace(current, id));
      await places.replan();
    } else await places.remove(id);
    assert.equal(watched.size, 0);
    assert.doesNotMatch(saved()!, /48\.87/);
    assert.deepEqual(places.snapshot().points, {});
    assert.equal(recordPlace(store.view.workspace, 'task', 't00'), undefined);
  }
});

test('"Delete all of it" leaves no place, point or reminder', async () => {
  const { places, watched, store, saved } = phone(withTasks(2));
  await places.setPoint(shop(store.view.workspace), point);
  await places.eraseAll();
  assert.equal(watched.size, 0);
  assert.equal(saved(), null);
  assert.deepEqual(store.view.workspace.places, []);
  assert.equal(store.view.workspace.tasks.length, 2);
});

test('a finished event and a hidden title are not told', () => {
  let state = addEvent(createWorkspace(), {
    id: 'e',
    title: 'Vet',
    date: '2030-05-06',
    start: '07:00',
    end: '08:00',
  });
  state = setPlaceOf(state, 'event', 'e', { name: 'Clinic', remind: 'arrive' }, now);
  assert.deepEqual(placeReminders(state, { [shop(state)]: point }, now, false), []);
});

test('no place name and no coordinate go into what a model reads on the phone', () => {
  let state = setPlaceOf(withTasks(1), 'task', 't00', { name: 'Clinic', remind: 'arrive' }, now);
  state = addEvent(state, {
    id: 'e',
    title: 'Vet',
    date: '2030-05-07',
    start: '10:00',
    end: '11:00',
  });
  state = setPlaceOf(state, 'event', 'e', { name: 'Harbour', remind: 'arrive' }, now);
  state = createRoom(state, { id: 'r', agentIds: ['maxelle'] });
  state = addMessage(state, 'r', { role: 'user', text: 'What is next?' });
  const told = JSON.stringify(replyContext(state, state.rooms[0]!, state.agents[0]!, now));
  assert.doesNotMatch(told, /Clinic|Harbour|48\.87|123\.39/);
});

test('routes are https links with the point only', () => {
  for (const app of ['apple', 'google', 'waze'] as const)
    assert.match(directions(app, point), /^https:\/\/[^ ]*-48\.876667,-123\.393333/);
  assert.equal(radiusFor(20), 150);
  assert.equal(radiusFor(900), 500);
});

test('location is offered up front on an iPhone only', () => {
  const location = { access: async () => 'ask' as const, ask: async () => true };
  const ids = (system: 'ios' | 'android') =>
    permissionList({ system, location }).map(({ id }) => id);
  assert.deepEqual(ids('ios'), ['location']);
  assert.deepEqual(ids('android'), []);
});

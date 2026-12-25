import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addEvent,
  addTask,
  calendarMessage,
  createWorkspace,
  parseWorkspace,
  planInstruction,
  recordPlace,
  removeEvent,
  removePlace,
  removeTask,
  renamePlace,
  setPlaceOf,
  type Workspace,
} from './index.js';

const now = new Date('2030-05-06T09:00:00.000Z');
const two = (value: number) => String(value).padStart(2, '0');
const day = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
const base = () =>
  addEvent(addTask(createWorkspace(), { id: 't1', title: 'Batteries' }), {
    id: 'e1',
    title: 'Vet',
    date: day,
    start: '17:00',
    end: '18:00',
  });
const read = (state: Workspace) => parseWorkspace(JSON.parse(JSON.stringify(state)));

test('one name is one place, and a link remembers how to remind', () => {
  let state = setPlaceOf(base(), 'task', 't1', { name: ' Shop ', remind: 'arrive' }, now);
  state = setPlaceOf(state, 'event', 'e1', { name: 'shop' }, now);
  assert.equal(state.places?.length, 1);
  assert.equal(state.places[0]!.name, 'Shop');
  assert.equal(recordPlace(state, 'task', 't1')?.link.remind, 'arrive');
  assert.equal(recordPlace(state, 'event', 'e1')?.link.remind, undefined);
  assert.deepEqual(read(state), state);
  assert.throws(() => setPlaceOf(state, 'task', 't1', { name: 'x'.repeat(41) }));
  assert.equal(recordPlace(setPlaceOf(state, 'task', 't1'), 'task', 't1'), undefined);
});

test('deleting a task or an event deletes its link, deleting a place frees its links', () => {
  let state = setPlaceOf(base(), 'task', 't1', { name: 'Shop' }, now);
  state = setPlaceOf(state, 'event', 'e1', { name: 'Clinic' }, now);
  assert.deepEqual(
    removeTask(state, 't1').placeLinks?.map((link) => link.kind),
    ['event'],
  );
  assert.deepEqual(
    removeEvent(state, 'e1').placeLinks?.map((link) => link.kind),
    ['task'],
  );
  const without = removePlace(state, state.places![0]!.id);
  assert.equal(without.tasks.length, 1);
  assert.equal(recordPlace(without, 'task', 't1'), undefined);
  assert.equal(recordPlace(without, 'event', 'e1')?.place.name, 'Clinic');
  const renamed = renamePlace(state, state.places![0]!.id, 'Corner shop');
  assert.equal(recordPlace(renamed, 'task', 't1')?.place.name, 'Corner shop');
  assert.throws(() => renamePlace(state, state.places![0]!.id, 'clinic'), /already/);
});

test('a coordinate or an address put into a place is not kept', () => {
  const state = setPlaceOf(base(), 'task', 't1', { name: 'Shop' }, now);
  const dirty = JSON.parse(JSON.stringify(state));
  Object.assign(dirty.places[0], { latitude: -48.87, longitude: -123.39, address: 'Nowhere 1' });
  Object.assign(dirty.placeLinks[0], { radius: 200, latitude: -48.87 });
  assert.doesNotMatch(JSON.stringify(parseWorkspace(dirty)), /48\.87|123\.39|Nowhere|radius/);
});

test('no place name is put into what an agent is told', () => {
  const state = {
    ...setPlaceOf(base(), 'event', 'e1', { name: 'Clinic' }, now),
    outside: [
      {
        id: 'a',
        device: { id: 'd', name: 'Mac' },
        service: 'apple-calendar' as const,
        at: now.toISOString(),
        events: [
          { id: 'o', title: 'Call', date: day, start: '10:00', end: '11:00', calendar: 'Work' },
        ],
      },
    ],
  };
  const told = calendarMessage(state, now, 'm') + planInstruction(now);
  assert.match(told, /Vet/);
  assert.doesNotMatch(told, /Clinic/);
});

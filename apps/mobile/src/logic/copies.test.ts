import assert from 'node:assert/strict';
import test from 'node:test';
import { addEvent, goesOf, markGoes, noteCopy, removeEvent, updateEvent } from '@maxelle/core';
import { createCopies, type CalendarEntry, type PhoneCalendar, type Permission } from './copies.js';
import { PhoneStore, type Storage } from './store.js';

const now = () => new Date(2026, 0, 5, 8, 0);
const lunch = { id: 'a', title: 'Lunch', date: '2026-01-06', start: '12:00', end: '13:00' };

function memory(): Storage {
  const saved = new Map<string, string>();
  return {
    read: async (key) => saved.get(key) ?? null,
    async write(entries) {
      for (const [key, value] of Object.entries(entries))
        if (value === null) saved.delete(key);
        else saved.set(key, value);
    },
  };
}

function fake() {
  const events = new Map<string, CalendarEntry>();
  let permission: Permission = 'granted';
  let next = 0;
  let asked = 0;
  const calendar: PhoneCalendar = {
    possible: ['apple', 'google'],
    permission: async () => permission,
    async request() {
      asked++;
      return permission;
    },
    targets: async () => ({ apple: { id: 'home', all: ['home'] } }),
    list: async () => [...events.values()],
    get: async (ref) => events.get(ref),
    async create(_calendar, entry) {
      const ref = 'e' + ++next;
      events.set(ref, entry);
      return ref;
    },
    update: async (ref, entry) => void events.set(ref, entry),
    remove: async (ref) => void events.delete(ref),
    openSettings: async () => {},
  };
  const titles = () => [...events.values()].map((entry) => entry.title);
  return {
    calendar,
    events,
    titles,
    asked: () => asked,
    set: (to: Permission) => (permission = to),
  };
}

async function phone(time = now) {
  const device = fake();
  const storage = memory();
  const store = new PhoneStore(storage);
  await store.load();
  const copies = createCopies(device.calendar, storage, store, time);
  const add = async (mark = true) => {
    copies.made(lunch.id);
    await store.update((state) =>
      markGoes(addEvent(state, lunch), lunch.id, { apple: mark }, now().toISOString()),
    );
    await copies.run();
  };
  return { ...device, store, storage, copies, add, goes: () => goesOf(store.view.workspace, 'a') };
}

test('a marked event is added once, changed and removed with the event', async () => {
  const it = await phone();
  await it.add();
  await it.copies.run();
  assert.deepEqual(it.titles(), ['Lunch']);
  assert.equal(it.goes()?.appleCopy?.was, '2026-01-06 12:00-13:00 Lunch');

  await it.store.update((state) => updateEvent(state, 'a', { title: 'Late lunch' }));
  await it.copies.run();
  assert.deepEqual(it.titles(), ['Late lunch']);

  await it.store.update((state) => removeEvent(state, 'a'));
  await it.copies.run();
  assert.deepEqual(it.titles(), []);
  assert.deepEqual(it.store.view.workspace.goes, []);
});

test('switching the mark off removes the copy, and a change by the person stays', async () => {
  const it = await phone();
  await it.add();
  const [ref] = [...it.events.keys()];
  it.events.set(ref!, { ...it.events.get(ref!)!, title: 'My lunch' });
  await it.store.update((state) => updateEvent(state, 'a', { title: 'Late lunch' }));
  await it.copies.run();
  assert.deepEqual(it.titles(), ['My lunch']);
  assert.deepEqual(it.copies.snapshot().changed, ['apple:a']);
  await it.store.update((state) => markGoes(state, 'a', { apple: false }, now().toISOString()));
  await it.copies.run();
  assert.deepEqual(it.titles(), []);
});

test('a refusal writes nothing, and nothing is asked without the person', async () => {
  const it = await phone();
  it.set('undetermined');
  await it.add();
  assert.deepEqual([it.titles(), it.asked()], [[], 0]);
  it.set('denied');
  assert.equal(await it.copies.allow(), 'denied');
  assert.deepEqual(it.titles(), []);
  assert.equal(it.goes()?.apple, true);
});

test('the same event is never added twice with a computer around', async () => {
  let time = now().getTime();
  const it = await phone(() => new Date(time));
  // Marked on the computer: the phone leaves it the first go.
  await it.store.update((state) =>
    markGoes(addEvent(state, lunch), 'a', { apple: true }, now().toISOString()),
  );
  await it.copies.run();
  assert.deepEqual(it.titles(), []);
  await it.store.update((state) =>
    noteCopy(state, 'a', 'apple', { by: 'mac', was: '2026-01-06 12:00-13:00 Lunch' }),
  );
  time += 10 * 60_000;
  await it.copies.run();
  assert.deepEqual(it.titles(), []);
  // The computer's copy is not the phone's to change or remove.
  await it.store.update((state) => removeEvent(state, 'a'));
  await it.copies.run();
  assert.equal(it.goes()?.appleCopy?.by, 'mac');
  it.copies.stop();
});

test('one that the calendar already has is left alone', async () => {
  const it = await phone();
  it.events.set('theirs', {
    title: 'Lunch',
    start: new Date(2026, 0, 6, 12),
    end: new Date(2026, 0, 6, 13),
  });
  await it.add();
  await it.store.update((state) => removeEvent(state, 'a'));
  await it.copies.run();
  assert.deepEqual(it.titles(), ['Lunch']);
});

test('a phone that was offline adds its event once when it is back', async () => {
  const it = await phone();
  await it.add();
  const again = createCopies(it.calendar, it.storage, it.store, now);
  await again.run();
  assert.deepEqual(it.titles(), ['Lunch']);
});

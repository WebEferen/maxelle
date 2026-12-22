import test from 'node:test';
import assert from 'node:assert/strict';
import { draftOf, inputOf } from './entry.js';

const now = new Date(2026, 0, 14, 9, 0);
const iso = (day: number, hour: number) => new Date(2026, 0, day, hour, 0).toISOString();

test('a new reminder is set for the time of the entry, and not in the past', () => {
  const draft = { ...draftOf(undefined, undefined, '2026-01-15'), title: 'Call', remind: true };
  assert.equal(inputOf({ ...draft, time: '10:00' }, false, undefined, now).reminderAt, iso(15, 10));
  assert.equal(
    inputOf({ ...draft, date: '2026-01-13', time: '10:00' }, false, undefined, now).reminderAt,
    '',
  );
});

test('a moved task keeps how long before it reminds', () => {
  const task = {
    id: 't',
    title: 'Call',
    agentId: '',
    date: '2026-01-15',
    time: '10:00',
    reminderAt: iso(15, 9),
    done: false,
    source: null,
  };
  const moved = { ...draftOf(task, undefined, ''), date: '2026-01-16' };
  assert.equal(inputOf(moved, false, task, now).reminderAt, iso(16, 9));
  assert.equal(inputOf({ ...moved, remind: false }, false, task, now).reminderAt, '');
});

test('an event without an end lasts half an hour', () => {
  const draft = { ...draftOf(undefined, undefined, '2026-01-15'), title: 'Vet', time: '17:00' };
  assert.deepEqual(inputOf(draft, true, undefined, now), {
    title: 'Vet',
    date: '2026-01-15',
    reminderAt: '',
    start: '17:00',
    end: '17:30',
  });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import type { CalendarEvent, Task } from '@maxelle/core';
import { groupTasks, hourRange, layoutDay, weekDays } from './planner-layout.js';

const event = (id: string, start: string, end: string): CalendarEvent => ({
  id,
  title: id,
  date: '2026-12-22',
  start,
  end,
  reminderAt: '',
});

test('a week runs from Monday to Sunday across a year end', () => {
  const days = weekDays('2027-01-03');
  assert.equal(days[0], '2026-12-28');
  assert.equal(days[6], '2027-01-03');
  assert.deepEqual(weekDays('2026-12-28'), days);
});

test('overlapping events share columns and separate ones keep the full width', () => {
  const blocks = layoutDay([
    event('a', '09:00', '10:00'),
    event('b', '09:30', '11:00'),
    event('c', '10:00', '10:30'),
    event('d', '12:00', '13:00'),
  ]);
  assert.deepEqual(
    blocks.map((block) => [block.event.id, block.column, block.columns]),
    [
      ['a', 0, 2],
      ['b', 1, 2],
      ['c', 0, 2],
      ['d', 0, 1],
    ],
  );
});

test('very short events are widened so they cannot hide each other', () => {
  const blocks = layoutDay([event('a', '09:00', '09:05'), event('b', '09:10', '09:20')]);
  assert.deepEqual(
    blocks.map((block) => [block.to - block.from, block.column]),
    [
      [30, 0],
      [30, 1],
    ],
  );
});

test('the visible hours widen for early and late events', () => {
  assert.deepEqual(hourRange([]), { start: 420, end: 1320 });
  assert.deepEqual(hourRange([event('a', '05:30', '06:00'), event('b', '23:00', '23:59')]), {
    start: 300,
    end: 1440,
  });
});

test('the visible hours include the current time', () => {
  assert.deepEqual(hourRange([], 3 * 60 + 50), { start: 180, end: 1320 });
  assert.deepEqual(hourRange([], 23 * 60), { start: 420, end: 1440 });
  assert.deepEqual(hourRange([], 12 * 60), { start: 420, end: 1320 });
});

test('tasks group by urgency with untimed ones after timed ones', () => {
  const task = (id: string, date: string, time = '', done = false): Task => ({
    id,
    title: id,
    agentId: '',
    date,
    time,
    reminderAt: '',
    done,
    source: null,
  });
  const groups = groupTasks(
    [
      task('none', ''),
      task('any', '2026-12-22'),
      task('timed', '2026-12-22', '08:00'),
      task('late', '2026-12-01'),
      task('next', '2027-01-01'),
      task('old', '2026-11-01', '', true),
      task('new', '2026-12-01', '', true),
    ],
    '2026-12-22',
  );
  assert.deepEqual(
    groups.map(([name, list]) => [name, list.map((item) => item.id)]),
    [
      ['Overdue', ['late']],
      ['Today', ['timed', 'any']],
      ['Upcoming', ['next']],
      ['No date', ['none']],
      ['Done', ['new', 'old']],
    ],
  );
});

import type { CalendarEvent, Task } from '@maxelle/core';
import { localDate, shiftDay } from './view-helpers.js';

/** Shortest drawn event, in minutes: it keeps a 24px target at 48px per hour. */
export const minimumBlock = 30;

export const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
export const clockText = (total: number) =>
  String(Math.floor(total / 60)).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0');

export function weekDays(day: string): string[] {
  const monday = shiftDay(day, -((localDate(day).getDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, index) => shiftDay(monday, index));
}

type Timed = Pick<CalendarEvent, 'start' | 'end'>;
export interface Block<T extends Timed = CalendarEvent> {
  event: T;
  from: number;
  to: number;
  column: number;
  columns: number;
}

/** Places one day's events so that overlapping ones share the width. */
export function layoutDay<T extends Timed>(events: readonly T[]): Block<T>[] {
  const blocks = events
    .map((event): Block<T> => {
      const from = minutes(event.start);
      const to = Math.max(minutes(event.end), from + minimumBlock);
      return { event, from, to, column: 0, columns: 1 };
    })
    .sort((a, b) => a.from - b.from || b.to - a.to);
  let cluster: Block<T>[] = [];
  let ends: number[] = [];
  const close = () => {
    for (const block of cluster) block.columns = ends.length;
    cluster = [];
    ends = [];
  };
  for (const block of blocks) {
    if (ends.length && block.from >= Math.max(...ends)) close();
    const free = ends.findIndex((end) => end <= block.from);
    block.column = free < 0 ? ends.length : free;
    ends[block.column] = block.to;
    cluster.push(block);
  }
  close();
  return blocks;
}

/** Visible hours, widened to fit every event and, when given, the current time. */
export function hourRange(events: readonly Timed[], now?: number): { start: number; end: number } {
  let start = Math.min(7 * 60, Math.floor((now ?? 7 * 60) / 60) * 60),
    end = Math.max(22 * 60, Math.ceil(((now ?? 0) + 1) / 60) * 60);
  for (const event of events) {
    const from = minutes(event.start);
    start = Math.min(start, Math.floor(from / 60) * 60);
    end = Math.max(end, Math.ceil(Math.max(minutes(event.end), from + minimumBlock) / 60) * 60);
  }
  return { start, end };
}

export type TaskGroup = 'Overdue' | 'Today' | 'Upcoming' | 'No date' | 'Done';

export function groupTasks(tasks: readonly Task[], today: string): [TaskGroup, Task[]][] {
  const groups: Record<TaskGroup, Task[]> = {
    Overdue: [],
    Today: [],
    Upcoming: [],
    'No date': [],
    Done: [],
  };
  for (const task of tasks)
    groups[
      task.done
        ? 'Done'
        : !task.date
          ? 'No date'
          : task.date < today
            ? 'Overdue'
            : task.date === today
              ? 'Today'
              : 'Upcoming'
    ].push(task);
  const order = (a: Task, b: Task) =>
    a.date.localeCompare(b.date) || (a.time || '24:00').localeCompare(b.time || '24:00');
  return (Object.keys(groups) as TaskGroup[])
    .filter((name) => groups[name].length)
    .map((name) => [name, groups[name].sort(name === 'Done' ? (a, b) => order(b, a) : order)]);
}

import type { CalendarEvent, Task } from '@maxelle/core';
import { clockTime } from './views.js';

export interface Draft {
  title: string;
  date: string;
  time: string;
  end: string;
  remind: boolean;
}

export function draftOf(
  task: Task | undefined,
  event: CalendarEvent | undefined,
  date: string,
): Draft {
  return {
    title: task?.title ?? event?.title ?? '',
    date: task?.date ?? event?.date ?? date,
    time: task?.time ?? event?.start ?? '',
    end: event?.end ?? '',
    remind: Boolean(task?.reminderAt || event?.reminderAt),
  };
}

const halfHourAfter = (time: string) => {
  const [hours = 0, minutes = 0] = time.split(':').map(Number);
  const total = Math.min(hours * 60 + minutes + 30, 23 * 60 + 59);
  return clockTime(new Date(2000, 0, 1, 0, total));
};

const instantOf = (date: string, time: string) =>
  date && time ? new Date(`${date}T${time}`) : undefined;

/**
 * What the reducers get. A reminder keeps its lead time when the entry moves. The reducers do that
 * for events themselves, and here it is done for tasks.
 */
export function inputOf(
  draft: Draft,
  isEvent: boolean,
  before: Task | CalendarEvent | undefined,
  now: Date,
) {
  const date = draft.date.trim();
  const time = draft.time.trim();
  const at = instantOf(date, time);
  let reminderAt = '';
  if (draft.remind) {
    if (before?.reminderAt) {
      const was = instantOf(before.date, 'start' in before ? before.start : before.time);
      reminderAt =
        isEvent || !at || !was
          ? before.reminderAt
          : new Date(Date.parse(before.reminderAt) + at.getTime() - was.getTime()).toISOString();
    } else if (at && at > now) reminderAt = at.toISOString();
  }
  return {
    title: draft.title,
    date,
    reminderAt,
    ...(isEvent ? { start: time, end: draft.end.trim() || halfHourAfter(time) } : { time }),
  };
}

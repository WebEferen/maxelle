import {
  agendaForDay,
  agentWork,
  reminders,
  messageTitle,
  oneLine,
  outsideEvents,
  unreadCount,
  type Room,
  type Workspace,
  listedRooms,
} from '@maxelle/core';

const two = (value: number) => String(value).padStart(2, '0');
export const dayKey = (date: Date) =>
  `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
export const clockTime = (date: Date) => `${two(date.getHours())}:${two(date.getMinutes())}`;
export const shiftDay = (key: string, days: number) => {
  const date = new Date(`${key}T12:00:00`);
  date.setDate(date.getDate() + days);
  return dayKey(date);
};
export const dayName = (key: string, style: Intl.DateTimeFormatOptions) =>
  new Date(`${key}T12:00:00`).toLocaleDateString('en-US', style);

/** "Today", "Tomorrow", a weekday within a week, else the date. */
export function dayLabel(key: string, now: Date): string {
  const today = dayKey(now);
  if (key === today) return 'Today';
  if (key === shiftDay(today, 1)) return 'Tomorrow';
  if (key === shiftDay(today, -1)) return 'Yesterday';
  if (key > today && key < shiftDay(today, 7)) return dayName(key, { weekday: 'long' });
  return dayName(key, { month: 'short', day: 'numeric' });
}

/** A message time in a list: the clock today, else a short day. */
export function listTime(iso: string, now: Date): string {
  const at = new Date(iso);
  const key = dayKey(at);
  if (key === dayKey(now)) return clockTime(at);
  if (key > shiftDay(dayKey(now), -7)) return dayName(key, { weekday: 'short' });
  return dayName(key, { month: 'short', day: 'numeric' });
}

export interface ChatRow {
  id: string;
  title: string;
  agentId: string;
  preview: string;
  at: string;
  unread: boolean;
}

const lastAt = (room: Room) => room.messages.at(-1)?.createdAt ?? room.createdAt;

export function chatRows(workspace: Workspace, search = ''): ChatRow[] {
  const wanted = search.trim().toLocaleLowerCase();
  const name = (id: string) => workspace.agents.find((agent) => agent.id === id)?.name ?? '';
  return listedRooms(workspace)
    .filter(
      (room) =>
        !wanted ||
        [room.title, ...room.messages.map((message) => message.text)].some((text) =>
          text.toLocaleLowerCase().includes(wanted),
        ),
    )
    .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || lastAt(b).localeCompare(lastAt(a)))
    .map((room) => {
      const last = room.messages.at(-1);
      const author = !last ? '' : last.role === 'user' ? 'You' : name(last.agentId);
      return {
        id: room.id,
        title: room.title,
        agentId: room.agentIds[0] ?? '',
        preview: last ? `${author}: ${oneLine(messageTitle(last))}` : 'Nothing said yet',
        at: lastAt(room),
        unread: unreadCount(room) > 0,
      };
    });
}

export interface NextUp {
  /** `outside` is an event of a connected calendar. It can only be read. */
  kind: 'task' | 'event' | 'outside';
  id: string;
  title: string;
  date: string;
  time: string;
}

/** What is still ahead today and later, soonest first. Overdue open tasks lead. */
export function nextUp(workspace: Workspace, now: Date): NextUp[] {
  const today = dayKey(now);
  const clock = clockTime(now);
  const tasks = workspace.tasks
    .filter((task) => !task.done && task.date)
    .map(({ id, title, date, time }): NextUp => ({ kind: 'task', id, title, date, time }));
  const events = workspace.events
    .filter((event) => event.date > today || (event.date === today && event.end > clock))
    .map(({ id, title, date, start }): NextUp => ({ kind: 'event', id, title, date, time: start }));
  const outside = outsideEvents(workspace)
    .filter(({ date, end, allDay }) => date > today || (date === today && (allDay || end > clock)))
    .map(
      ({ id, title, date, start, allDay }): NextUp => ({
        kind: 'outside',
        id,
        title,
        date,
        time: allDay ? '' : start,
      }),
    );
  return [...tasks, ...events, ...outside].sort((a, b) =>
    (a.date + (a.time || '99:99')).localeCompare(b.date + (b.time || '99:99')),
  );
}

export function headline(workspace: Workspace, now: Date): [string, string] {
  const day = dayKey(now);
  const theirs = outsideEvents(workspace, day).length;
  const today =
    agendaForDay(workspace, day).filter((item) => item.kind === 'event' || !item.record.done)
      .length + theirs;
  if (!theirs && !workspace.tasks.length && !workspace.events.length && !workspace.rooms.length)
    return ['Hello.', 'What is on your mind?'];
  if (!today) return ['A free day.', 'Nothing is planned.'];
  return ['Today.', today === 1 ? 'One thing on your plan.' : `${today} things on your plan.`];
}

export interface Coming {
  id: string;
  kind: 'task' | 'event';
  recordId: string;
  title: string;
  at: string;
}
export const comingUp = (workspace: Workspace, now: Date, count = 8): Coming[] =>
  reminders(workspace)
    .filter(({ at }) => at > now.toISOString())
    .sort((a, b) => a.at.localeCompare(b.at))
    .slice(0, count);

export function doing(workspace: Workspace, agentId: string): string {
  const { tasks } = agentWork(workspace, agentId);
  if (tasks[0]) return tasks.length === 1 ? tasks[0].title : `${tasks.length} open tasks`;
  return 'Nothing waiting';
}

/** Monday first, as numbers of Date. */
export const weekDays = [1, 2, 3, 4, 5, 6, 0];
export const weekDayName = (day: number, style: 'short' | 'long' = 'short') =>
  // 2026-02-01 is a Sunday.
  dayName(`2026-02-0${day + 1}`, { weekday: style });

export function daysText(days: readonly number[]): string {
  const chosen = weekDays.filter((day) => days.includes(day));
  const key = chosen.join('');
  if (key === '1234560') return 'Every day';
  if (key === '12345') return 'Weekdays';
  if (key === '60') return 'Weekends';
  return chosen.map((day) => weekDayName(day)).join(', ');
}

export const sizeLabel = (bytes: number): string =>
  bytes < 1000
    ? `${bytes} B`
    : bytes < 999_500
      ? `${Math.round(bytes / 1000)} KB`
      : `${(bytes / 1_000_000).toFixed(1)} MB`;

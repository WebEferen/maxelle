import {
  agentShape,
  openQuestions,
  updateTask,
  waitingCards,
  type Task,
  type Workspace,
} from '@maxelle/core';
import { clockTime, dayKey, shiftDay } from './views.js';

/** What widgets and Live Activities show. It leaves the encrypted store, so it holds no more. */
export interface GlanceRow {
  id: string;
  time: string;
  /** Empty when titles are hidden. */
  title: string;
  url: string;
}

export interface TodayProps {
  events: GlanceRow[];
  tasks: GlanceRow[];
  moreEvents: number;
  moreTasks: number;
  waiting: number;
  waitingLine: string;
  done?: { line: string; shape: string };
  /** Past the days the app has written ahead. */
  old: boolean;
  canTick: boolean;
  /** Folder of the pictures. */
  art: string;
  /** Written by the widget itself. */
  ticked: string[];
}

export interface TodayEntry {
  date: Date;
  props: TodayProps;
}

export interface WorkProps {
  phase: 'working' | 'waiting' | 'done';
  shape: string;
  who: string;
  doing: string;
  done: number;
  total: number;
  since: number;
  art: string;
  url: string;
}

export interface NextProps {
  title: string;
  time: string;
  start: number;
  since: number;
  art: string;
  url: string;
}

export interface Followed {
  kind: 'task' | 'event';
  id: string;
}

export const eventLimit = 3;
export const taskLimit = 5;
const daysAhead = 7;
const titleLimit = 80;
const dayMs = 24 * 60 * 60_000;
/** iOS keeps a Live Activity running for eight hours. */
export const followAheadMs = 8 * 60 * 60_000;

export const link = (path: string) => 'maxelle:///' + path;
export const entryLink = ({ kind, id }: Followed) =>
  link(`add?kind=${kind}&id=${encodeURIComponent(id)}`);

const short = (text: string, limit = titleLimit) => {
  const line = text.trim().split('\n')[0]!.trim();
  return line.length > limit ? line.slice(0, limit - 1).trimEnd() + '…' : line;
};

export const waitingCount = (workspace: Workspace, now: Date, roomId?: string) =>
  [...waitingCards(workspace), ...openQuestions(workspace, now)].filter(
    (entry) => !roomId || entry.roomId === roomId,
  ).length;

export const waitingLine = (count: number) =>
  !count ? '' : count === 1 ? '1 thing waits for your yes' : `${count} things wait for your yes`;

function lastDone(workspace: Workspace, at: Date, hidden: boolean): TodayProps['done'] {
  let found: { at: number; agentId: string; text: string; count: number } | undefined;
  for (const { team, messages } of workspace.rooms) {
    const parts = team?.parts.filter((part) => part.state === 'done') ?? [];
    const part = parts.at(-1);
    const when = Date.parse(messages.at(-1)?.createdAt ?? '');
    if (part && when && (!found || when > found.at))
      found = { at: when, agentId: part.agentId, text: part.text, count: parts.length };
  }
  if (!found || at.getTime() - found.at > dayMs) return undefined;
  const name = workspace.agents.find(({ id }) => id === found.agentId)?.name ?? 'An agent';
  return {
    shape: agentShape(found.agentId),
    line: hidden
      ? `${found.count} ${found.count === 1 ? 'part' : 'parts'} finished at ${clockTime(new Date(found.at))}`
      : short(`${name} finished: ${found.text}`),
  };
}

/** An event that ends after midnight stays for the rest of its own day. */
const endOf = ({ start, end }: { start: string; end: string }) => (end > start ? end : '23:59');
const by = (a: string, b: string) => a.localeCompare(b);

/**
 * What the Today widget shows now and at every later moment that changes it without the app: an
 * event ends, or a day turns over.
 */
export function todayTimeline(
  workspace: Workspace,
  now: Date,
  { hidden, art, canTick }: { hidden: boolean; art: string; canTick: boolean },
): TodayEntry[] {
  const today = dayKey(now);
  const clock = clockTime(now);
  const last = shiftDay(today, daysAhead - 1);
  const soon = (date: string) => date >= today && date <= last;
  const events = workspace.events.filter(
    (event) => soon(event.date) && (event.date > today || endOf(event) > clock),
  );
  const tasks = workspace.tasks.filter((task) => !task.done && soon(task.date));
  // Never more than these are written, across all the moments together.
  const shownEvents = [...events]
    .sort((a, b) => by(a.date + a.start, b.date + b.start))
    .slice(0, eventLimit);
  const shownTasks = [...tasks]
    .sort((a, b) => by(a.date + (a.time || '99:99'), b.date + (b.time || '99:99')))
    .slice(0, taskLimit);
  const moments = [
    now,
    ...shownEvents.map((event) => new Date(`${event.date}T${endOf(event)}`)),
    ...Array.from(
      { length: daysAhead },
      (_, index) => new Date(`${shiftDay(today, index + 1)}T00:00`),
    ),
  ]
    .filter((at) => at >= now)
    .sort((a, b) => a.getTime() - b.getTime())
    .filter((at, index, all) => !index || at.getTime() !== all[index - 1]!.getTime());

  return moments.map((date) => {
    const day = dayKey(date);
    const time = clockTime(date);
    const still = (event: { date: string; start: string; end: string }) =>
      event.date === day && endOf(event) > time;
    const rows = shownEvents.filter(still).map((event): GlanceRow => {
      return {
        id: event.id,
        time: event.start,
        title: hidden ? '' : short(event.title),
        url: entryLink({ kind: 'event', id: event.id }),
      };
    });
    const open = shownTasks
      .filter((task) => task.date === day)
      .map((task): GlanceRow => {
        return {
          id: task.id,
          time: task.time,
          title: hidden ? '' : short(task.title),
          url: entryLink({ kind: 'task', id: task.id }),
        };
      });
    const waiting = waitingCount(workspace, now);
    const done = lastDone(workspace, date, hidden);
    return {
      date,
      props: {
        events: rows,
        tasks: open,
        moreEvents: events.filter(still).length - rows.length,
        moreTasks: tasks.filter((task) => task.date === day).length - open.length,
        waiting,
        waitingLine: waitingLine(waiting),
        ...(done ? { done } : {}),
        old: day > last,
        canTick: canTick && !hidden,
        art,
        ticked: [],
      },
    };
  });
}

/** Nothing of the person, for after signing out. */
export const blankToday = (now: Date, art: string): TodayEntry[] => [
  {
    date: now,
    props: {
      events: [],
      tasks: [],
      moreEvents: 0,
      moreTasks: 0,
      waiting: 0,
      waitingLine: '',
      old: true,
      canTick: false,
      art,
      ticked: [],
    },
  },
];

/** Kept in the encrypted store, to see whether a task changed since the widget was drawn. */
export const stampOf = ({ title, date, time, reminderAt, done }: Task) =>
  JSON.stringify([title, date, time, reminderAt, done]);

export function stampsOf(workspace: Workspace, entries: readonly TodayEntry[]) {
  const shown = new Set(entries.flatMap(({ props }) => props.tasks.map(({ id }) => id)));
  return Object.fromEntries(
    workspace.tasks.filter(({ id }) => shown.has(id)).map((task) => [task.id, stampOf(task)]),
  );
}

export const applyTicks = (
  workspace: Workspace,
  ids: readonly string[],
  stamps: Readonly<Record<string, string>>,
): Workspace =>
  ids.reduce((next, id) => {
    const task = next.tasks.find((entry) => entry.id === id);
    return task && stamps[id] === stampOf(task) ? updateTask(next, id, { done: true }) : next;
  }, workspace);

export type Job =
  | { state: 'gone' }
  | { state: 'paused' }
  | { state: 'over' }
  | {
      state: 'going';
      /** When a computer was asked. Short answers need nothing on the lock screen. */
      askedAt?: number;
      props: Omit<WorkProps, 'since' | 'art'>;
    };

/** The longer job of one conversation: a team, or a question a computer has. */
export function jobOf(workspace: Workspace, roomId: string, now: Date, hidden: boolean): Job {
  const room = workspace.rooms.find(({ id }) => id === roomId);
  if (!room) return { state: 'gone' };
  const agent = (id: string) => workspace.agents.find((entry) => entry.id === id);
  const waiting = waitingCount(workspace, now, roomId);
  const { team } = room;
  const asked = room.messages.findLast(({ role }) => role === 'user')?.ask;
  const teamGoes = team?.state === 'working' || team?.state === 'asked';
  const askGoes = asked && asked.state !== 'failed';
  if (!teamGoes && !askGoes && !waiting)
    return { state: team?.state === 'paused' ? 'paused' : 'over' };
  const run = teamGoes ? team : undefined;
  const parts = run?.parts ?? [];
  const doing = parts.filter((part) => part.state === 'doing');
  const lead = doing[0]?.agentId ?? run?.lead ?? asked?.agentIds[0] ?? room.agentIds[0] ?? '';
  const needsYes = waiting > 0 || run?.state === 'asked';
  return {
    state: 'going',
    ...(!run && !waiting && asked ? { askedAt: Date.parse(asked.at) } : {}),
    props: {
      phase: needsYes ? 'waiting' : 'working',
      shape: agentShape(lead),
      who: agent(lead)?.name ?? 'Maxelle',
      doing: hidden ? '' : short(doing[0]?.text ?? '', 60),
      done: parts.filter((part) => part.state === 'done').length,
      total: parts.length,
      url: link(needsYes && !waiting ? 'chat/' + encodeURIComponent(roomId) : 'waiting'),
    },
  };
}

/** The moment of an entry that can be followed on the lock screen. */
export function followable(workspace: Workspace, { kind, id }: Followed, hidden: boolean) {
  const record =
    kind === 'event'
      ? workspace.events.find((entry) => entry.id === id)
      : workspace.tasks.find((entry) => entry.id === id && !entry.done);
  if (!record) return undefined;
  const time = 'start' in record ? record.start : record.time;
  if (!record.date || !time) return undefined;
  return {
    start: new Date(`${record.date}T${time}`).getTime(),
    time,
    title: hidden ? '' : short(record.title, 60),
    url: entryLink({ kind, id }),
  };
}

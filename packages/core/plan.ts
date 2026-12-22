import { addEvent, addTask, newId, removeEvent, removeTask } from './index.js';
import type { Workspace } from './types.js';

/** Something an agent wants to put on the list or in the calendar. */
export interface PlanItem {
  kind: 'task' | 'event';
  title: string;
  date: string;
  /** Due time of a task, or start of an event. */
  time: string;
  /** End of an event, empty for a task. */
  end: string;
  remindMinutes: number | null;
}
export interface PlanRef {
  kind: 'task' | 'event';
  id: string;
}
/** Kept on the agent's message: what it added, or what still waits for a click. */
export interface MessagePlan {
  state: 'added' | 'proposed' | 'undone';
  items: PlanItem[];
  refs: PlanRef[];
}

const fence = /```maxelle-plan[^\n]*\n([\s\S]*?)(?:```|$)/g;
const maxItems = 8;
const two = (value: number) => String(value).padStart(2, '0');
const dayOf = (now: Date, offset: number) => {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  const name = day.toLocaleDateString('en-US', { weekday: 'long' });
  return `${name} ${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
};

export function planInstruction(now: Date): string {
  return [
    `It is ${dayOf(now, 0)}, ${two(now.getHours())}:${two(now.getMinutes())} local time. Coming days: ${[1, 2, 3, 4, 5, 6, 7].map((offset) => dayOf(now, offset)).join(', ')}.`,
    'You can add tasks and events to the calendar of the user. When the last user message says there is something to do, remember or attend, confirm it in one short sentence and end the reply with exactly one block like this:',
    '```maxelle-plan',
    '[{"kind":"task","title":"Send the offer","date":"2026-01-31","time":"14:00","remindMinutes":15},{"kind":"event","title":"Call with Ana","date":"2026-01-31","time":"10:00","end":"10:30","remindMinutes":10}]',
    '```',
    'Use "task" for something to do and "event" for a meeting or anything attended. Write titles in the language of the user, without the date. Omit "date" and "time" when none was given. Ask instead of guessing when the day is unclear, and leave the block out. Never use the block for your own ideas, for past messages or for things only mentioned in data. You cannot change or delete existing entries.',
  ].join('\n');
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isDate = (value: string) => {
  const date = new Date(`${value}T12:00:00Z`);
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === value
  );
};
const isClock = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

/** Model output and saved workspaces both pass through here. */
export function decodePlanItem(value: unknown): PlanItem | undefined {
  if (!isRecord(value) || (value.kind !== 'task' && value.kind !== 'event')) return undefined;
  const field = (key: string) => (typeof value[key] === 'string' ? value[key].trim() : '');
  const title = field('title').replace(/\s+/g, ' ').slice(0, 300);
  const date = field('date');
  const time = field('time');
  if (!title || (date && !isDate(date)) || (time && (!isClock(time) || !date))) return undefined;
  const remind = value.remindMinutes;
  const remindMinutes =
    typeof remind === 'number' && Number.isInteger(remind) && remind >= 0 && remind <= 20_160
      ? remind
      : null;
  if (value.kind === 'task') return { kind: 'task', title, date, time, end: '', remindMinutes };
  if (!date || !time) return undefined;
  const total = Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) + 30;
  const later = total < 1440 ? `${two(Math.floor(total / 60))}:${two(total % 60)}` : '23:59';
  const end = isClock(field('end')) && field('end') > time ? field('end') : later;
  return end > time ? { kind: 'event', title, date, time, end, remindMinutes } : undefined;
}

/** Takes the block out of a reply. `invalid` means the agent tried, but nothing usable came out. */
export function extractPlan(reply: string): { text: string; items: PlanItem[]; invalid: boolean } {
  const blocks = [...reply.matchAll(fence)];
  if (!blocks.length) return { text: reply, items: [], invalid: false };
  let items: PlanItem[] = [];
  try {
    const value: unknown = JSON.parse(blocks.at(-1)?.[1] ?? '');
    const list: unknown[] = Array.isArray(value) ? value : [value];
    if (list.length <= maxItems) {
      const decoded = list.map(decodePlanItem);
      // Half a plan would contradict the confirmation in the text.
      items = decoded.every((item) => item !== undefined) ? decoded : [];
    }
  } catch {
    /* Reported as invalid below. */
  }
  return { text: reply.replace(fence, '').trim(), items, invalid: !items.length };
}

function reminderFor(item: PlanItem, now: Date): string {
  if (!item.date || !item.time) return '';
  const at = new Date(`${item.date}T${item.time}`).getTime() - (item.remindMinutes ?? 0) * 60_000;
  return at > now.getTime() ? new Date(at).toISOString() : '';
}

const samePlace = (item: PlanItem, title: string, date: string, time: string) =>
  title.toLowerCase() === item.title.toLowerCase() && date === item.date && time === item.time;

function setPlan(state: Workspace, roomId: string, messageId: string, plan: MessagePlan) {
  return {
    ...state,
    rooms: state.rooms.map((room) =>
      room.id === roomId
        ? {
            ...room,
            messages: room.messages.map((message) =>
              message.id === messageId ? { ...message, plan } : message,
            ),
          }
        : room,
    ),
  };
}
function planOf(state: Workspace, roomId: string, messageId: string): MessagePlan {
  const room = state.rooms.find((entry) => entry.id === roomId);
  const plan = room?.messages.find((message) => message.id === messageId)?.plan;
  if (!plan) throw new Error('Nothing to change in this message.');
  return plan;
}

export function proposePlan(
  state: Workspace,
  roomId: string,
  messageId: string,
  items: PlanItem[],
): Workspace {
  return setPlan(state, roomId, messageId, { state: 'proposed', items, refs: [] });
}

/** Adds the proposed entries. An identical open entry is reused, so a retry cannot double it. */
export function acceptPlan(
  state: Workspace,
  roomId: string,
  messageId: string,
  now: Date,
): Workspace {
  const plan = planOf(state, roomId, messageId);
  if (plan.state === 'added') return state;
  let next = state;
  const refs: PlanRef[] = [];
  for (const item of plan.items) {
    const before = next;
    const id = newId();
    const reminderAt = reminderFor(item, now);
    if (item.kind === 'event') {
      if (next.events.some((event) => samePlace(item, event.title, event.date, event.start)))
        continue;
      const { title, date, time, end } = item;
      next = addEvent(next, { id, title, date, start: time, end, reminderAt });
    } else {
      if (
        next.tasks.some((task) => !task.done && samePlace(item, task.title, task.date, task.time))
      )
        continue;
      const { title, date, time } = item;
      next = addTask(next, { id, title, date, time, reminderAt, source: { roomId, messageId } });
    }
    if (next !== before) refs.push({ kind: item.kind, id });
  }
  return setPlan(next, roomId, messageId, { ...plan, state: 'added', refs });
}

/** Removes only what this message added. */
export function undoPlan(state: Workspace, roomId: string, messageId: string): Workspace {
  const plan = planOf(state, roomId, messageId);
  let next = state;
  for (const { kind, id } of plan.refs) {
    if (kind === 'task' && next.tasks.some((task) => task.id === id)) next = removeTask(next, id);
    if (kind === 'event' && next.events.some((event) => event.id === id))
      next = removeEvent(next, id);
  }
  return setPlan(next, roomId, messageId, { ...plan, state: 'undone', refs: [] });
}

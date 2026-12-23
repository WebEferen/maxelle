import { assistantOf, patchAssistant } from './assistant.js';
import type { Room, Workspace } from './types.js';

/** Something the person does again and again, worked out only from what they let Maxelle learn from. */
export type Habit = {
  key: string;
  /** Different days it was seen on. */
  days: number;
  /** The first of those times. */
  since: string;
  /** The usual time, rounded to a quarter. */
  time: string;
  roomId: string;
  agentId: string;
  title: string;
} & (
  | { kind: 'repeat'; request: string; weekdays: number[] }
  /** A conversation picked up at about this time of the day. */
  | { kind: 'return' }
);

const lookBackDays = 28;
const leastDays = 3;
const nearMinutes = 75;
const dayMs = 86_400_000;

const words = (text: string): string[] => [
  ...new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []),
];
function alike(a: readonly string[], b: readonly string[]): boolean {
  const shared = a.filter((word) => b.includes(word)).length;
  return shared > 0 && shared / (a.length + b.length - shared) >= 0.6;
}
const dayOf = (at: Date) => `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`;
const minuteOf = (at: Date) => at.getHours() * 60 + at.getMinutes();
const clock = (minute: number) => {
  const quarter = Math.min(Math.round(minute / 15) * 15, 1425);
  return [Math.floor(quarter / 60), quarter % 60].map((n) => String(n).padStart(2, '0')).join(':');
};

interface Sent {
  at: Date;
  text: string;
  words: string[];
  room: Room;
  agentId: string;
}

/** The time most of them share, when they were sent on enough different days. */
function regular(
  sent: readonly Sent[],
): { days: number; minute: number; near: Sent[] } | undefined {
  const minutes = sent.map(({ at }) => minuteOf(at)).sort((a, b) => a - b);
  const minute = minutes[Math.floor(minutes.length / 2)];
  if (minute === undefined) return undefined;
  const near = sent.filter(({ at }) => Math.abs(minuteOf(at) - minute) <= nearMinutes);
  const days = new Set(near.map(({ at }) => dayOf(at))).size;
  return days >= leastDays && near.length * 3 >= sent.length * 2
    ? { days, minute, near }
    : undefined;
}

/** `all` lists every habit, also those that are not worth offering right now. */
export function habits(state: Workspace, now: Date, all = false): Habit[] {
  const { routines, activity, quietHabits = [] } = assistantOf(state);
  if (!routines.enabled || !routines.sources.includes('threads')) return [];
  const since = now.getTime() - lookBackDays * dayMs;
  const allowed = new Set(
    activity.filter(({ source }) => source === 'threads').map((record) => record.id),
  );
  const sent: Sent[] = state.rooms.flatMap((room) =>
    room.messages.flatMap((message, index) => {
      const at = new Date(message.createdAt);
      if (message.role !== 'user' || message.automated || !allowed.has(message.id)) return [];
      if (!(at.getTime() >= since) || at > now) return [];
      const answer = room.messages.slice(index + 1).find(({ role }) => role === 'assistant');
      const agentId = answer?.agentId || room.agentIds[0] || '';
      return [{ at, text: message.text.trim(), words: words(message.text), room, agentId }];
    }),
  );
  sent.sort((a, b) => a.at.getTime() - b.at.getTime());

  const found: Habit[] = [];
  const automated = (state.automations ?? []).map((item) => words(item.instruction));
  const quiet = quietHabits.map((key) => key.slice(key.indexOf(':') + 1).split(' '));
  const groups: Sent[][] = [];
  for (const entry of sent) {
    // One or two words ("ok", "tak dalej") are answers, not requests.
    if (entry.words.length < 3 || entry.text.length > 600) continue;
    const group = groups.find((known) => alike(known[0]!.words, entry.words));
    if (group) group.push(entry);
    else groups.push([entry]);
  }
  for (const group of groups) {
    const usual = regular(group);
    const last = usual?.near.at(-1);
    if (!usual || !last) continue;
    if ([...automated, ...quiet].some((known) => alike(known, last.words))) continue;
    const weekdays = [...new Set(usual.near.map(({ at }) => at.getDay()))].sort();
    found.push({
      kind: 'repeat',
      key: 'repeat:' + last.words.join(' ').slice(0, 680),
      days: usual.days,
      since: usual.near[0]!.at.toISOString(),
      time: clock(usual.minute),
      roomId: last.room.id,
      agentId: last.agentId,
      title: last.room.title,
      request: last.text,
      weekdays,
    });
  }

  const today = dayOf(now);
  for (const room of state.rooms) {
    const key = 'return:' + room.id;
    const own = sent.filter((entry) => entry.room === room);
    if (quietHabits.includes(key) || (!all && own.some(({ at }) => dayOf(at) === today))) continue;
    const usual = regular(own);
    if (!usual || (!all && Math.abs(minuteOf(now) - usual.minute) > nearMinutes)) continue;
    found.push({
      kind: 'return',
      key,
      days: usual.days,
      since: usual.near[0]!.at.toISOString(),
      time: clock(usual.minute),
      roomId: room.id,
      agentId: own.at(-1)?.agentId ?? '',
      title: room.title,
    });
  }
  found.sort((a, b) => b.days - a.days);
  return all ? found : found.slice(0, 3);
}

/** The person said no, so this one is not suggested again. */
export function quietHabit(state: Workspace, key: string): Workspace {
  const quiet = assistantOf(state).quietHabits ?? [];
  if (quiet.includes(key)) return state;
  return patchAssistant(state, { quietHabits: [...quiet, key].slice(-50) });
}

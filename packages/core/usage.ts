import type { Workspace } from './types.js';

export interface UsageDay {
  date: string;
  /** What the person wrote. */
  messages: number;
  answers: number;
  automations: number;
  total: number;
  /** 0 for nothing, then 1 to 4 against the busiest days shown. */
  level: 0 | 1 | 2 | 3 | 4;
}
export interface Usage {
  /** From Monday to Sunday. The last week ends today. */
  weeks: UsageDay[][];
  messages: number;
  answers: number;
  automations: number;
  activeDays: number;
  busiest?: UsageDay;
}

const keyOf = (date: Date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');

/** How much happened on each day, from the conversations every device already has. */
export function usage(state: Workspace, now = new Date(), weeks = 26): Usage {
  const sinceMonday = (now.getDay() + 6) % 7;
  const length = (weeks - 1) * 7 + sinceMonday + 1;
  const days: UsageDay[] = Array.from({ length }, (_, index) => ({
    date: keyOf(
      new Date(now.getFullYear(), now.getMonth(), now.getDate() - (length - 1 - index), 12),
    ),
    messages: 0,
    answers: 0,
    automations: 0,
    total: 0,
    level: 0,
  }));
  const byDate = new Map(days.map((day) => [day.date, day]));
  for (const room of state.rooms)
    for (const message of room.messages) {
      const day = byDate.get(keyOf(new Date(message.createdAt)));
      if (!day) continue;
      if (message.role === 'assistant') day.answers++;
      else if (message.automated) day.automations++;
      else day.messages++;
      day.total++;
    }
  const busy = days.filter((day) => day.total);
  const sorted = busy.map((day) => day.total).sort((a, b) => a - b);
  // One very busy day must not make all the others look empty.
  const top = sorted[Math.floor((sorted.length - 1) * 0.9)] ?? 0;
  for (const day of busy)
    day.level = Math.min(4, Math.max(1, Math.ceil((day.total / top) * 4))) as UsageDay['level'];
  const sum = (key: 'messages' | 'answers' | 'automations') =>
    days.reduce((total, day) => total + day[key], 0);
  const busiest = busy.reduce<UsageDay | undefined>(
    (best, day) => (!best || day.total >= best.total ? day : best),
    undefined,
  );
  return {
    weeks: Array.from({ length: weeks }, (_, week) => days.slice(week * 7, week * 7 + 7)),
    messages: sum('messages'),
    answers: sum('answers'),
    automations: sum('automations'),
    activeDays: busy.length,
    ...(busiest ? { busiest } : {}),
  };
}

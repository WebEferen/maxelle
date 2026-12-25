import { assistantOf, logAction, patchAssistant } from './assistant.js';
import { updateEvent } from './index.js';
import { outsideEvents } from './outside.js';
import type { CalendarEvent, OutsideEvent, Workspace } from './types.js';

export interface Slot {
  date: string;
  start: string;
  end: string;
}
export interface Overlap {
  /** Changes whenever either event moves, so an old answer never applies to a new clash. */
  key: string;
  /** The event the proposal would move. */
  event: CalendarEvent;
  other: CalendarEvent | OutsideEvent;
  slot: Slot;
}

const lookAheadDays = 7;
const step = 15;
const day = { from: 9 * 60, to: 18 * 60 };
const minutes = (clock: string) => Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3));
const two = (value: number) => String(value).padStart(2, '0');
const clockOf = (value: number) => `${two(Math.floor(value / 60))}:${two(value % 60)}`;
const dateOf = (now: Date, offset: number) => {
  const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
  return {
    key: `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`,
    weekend: date.getDay() % 6 === 0,
  };
};
const clash = (a: Slot, b: Slot) => a.date === b.date && a.start < b.end && b.start < a.end;
const mark = (event: CalendarEvent | OutsideEvent) =>
  `${event.id}@${event.date}T${event.start}-${event.end}`;

function freeSlot(state: Workspace, event: CalendarEvent, now: Date): Slot | undefined {
  const length = minutes(event.end) - minutes(event.start);
  // Something that takes a whole day, such as a holiday, leaves its hours free.
  const outside = outsideEvents(state).filter((entry) => !entry.allDay);
  const others = [...state.events.filter((entry) => entry.id !== event.id), ...outside];
  for (let offset = 0; offset <= lookAheadDays * 2; offset++) {
    const { key: date, weekend } = dateOf(now, offset);
    if (date < event.date || (weekend && date !== event.date)) continue;
    const busy = others.filter((entry) => entry.date === date);
    const soonest = offset === 0 ? now.getHours() * 60 + now.getMinutes() + step : 0;
    const from = Math.max(day.from, soonest, date === event.date ? minutes(event.start) : 0);
    for (let at = Math.ceil(from / step) * step; at + length <= day.to; at += step) {
      const slot = { date, start: clockOf(at), end: clockOf(at + length) };
      if (!busy.some((entry) => clash(slot, entry))) return slot;
    }
  }
  return undefined;
}

/** The next clash in the coming week that has a free slot and was not already answered. */
export function nextOverlap(state: Workspace, now: Date): Overlap | undefined {
  const kept = assistantOf(state).keptOverlaps ?? [];
  const today = dateOf(now, 0).key;
  const last = dateOf(now, lookAheadDays).key;
  const clock = clockOf(now.getHours() * 60 + now.getMinutes());
  const outside = new Set<CalendarEvent | OutsideEvent>(
    outsideEvents(state).filter((event) => !event.allDay),
  );
  const upcoming = [...state.events, ...outside]
    .filter((event) => event.date >= today && event.date <= last)
    .filter((event) => event.date > today || event.start > clock)
    .sort((a, b) => (a.date + a.start + a.id).localeCompare(b.date + b.start + b.id));
  for (const [index, first] of upcoming.entries()) {
    for (const second of upcoming.slice(index + 1)) {
      if (second.date !== first.date || second.start >= first.end) break;
      if (outside.has(first) && outside.has(second)) continue;
      // Only an event of Maxelle can be moved.
      const [other, event] = outside.has(second)
        ? [second, first as CalendarEvent]
        : [first, second as CalendarEvent];
      const key = `${mark(other)}|${mark(event)}`;
      const slot = kept.includes(key) ? undefined : freeSlot(state, event, now);
      if (slot) return { key, event, other, slot };
    }
  }
  return undefined;
}

/** Applies exactly the proposal that was shown, or refuses when anything changed since. */
export function approveOverlap(
  state: Workspace,
  shown: { key: string; slot: Slot },
  now: Date,
): Workspace {
  const current = nextOverlap(state, now);
  const same =
    current?.key === shown.key && JSON.stringify(current.slot) === JSON.stringify(shown.slot);
  if (!current || !same) throw new Error('The calendar changed. Check the new proposal first.');
  const { event, other, slot } = current;
  return logAction(updateEvent(state, event.id, slot), {
    id: crypto.randomUUID(),
    kind: 'moved',
    title: `Moved ${event.title} to ${slot.date}, ${slot.start}`.slice(0, 600),
    reason: `You approved it because it overlapped with ${other.title}`.slice(0, 1000),
    data: [event.title, other.title],
    at: now.toISOString(),
  });
}

export function keepOverlap(state: Workspace, key: string): Workspace {
  const kept = assistantOf(state).keptOverlaps ?? [];
  if (kept.includes(key)) return state;
  return patchAssistant(state, { keptOverlaps: [...kept, key].slice(-50) });
}

import * as core from '@maxelle/core';
import type { Brief, BriefFact, Habit, Overlap, Reminder, Workspace } from '@maxelle/core';
import type { Routine } from '@maxelle/emotion';
import type { Assistant, AssistantView } from './assistant.js';
import { sourceMessage } from './proactive.js';

/** A move approved on this visit, shown in place until the person leaves the page. */
export interface MovedMeeting {
  key: string;
  eventId: string;
  reminders: number;
}
export type ForYouItem =
  | { kind: 'clash'; key: string; overlap: Overlap }
  | { kind: 'moved'; key: string; moved: MovedMeeting }
  | { kind: 'ask'; key: string; routine: Routine }
  | { kind: 'brief'; key: string; brief: Brief; opened: boolean }
  | { kind: 'offer'; key: string; offer: NonNullable<AssistantView['offer']> }
  | { kind: 'habit'; key: string; habit: Habit }
  | { kind: 'due' | 'upcoming'; key: string; reminder: Reminder };

function upcomingReminders(state: Workspace, now: Date): Reminder[] {
  const due = new Set(core.dueReminders(state, now).map((item) => item.id));
  return core
    .dueReminders(state, new Date(now.getTime() + 86_400_000))
    .filter((item) => !due.has(item.id) && item.at > now.toISOString());
}

export function forYouItems(
  state: Workspace,
  assistant: Assistant,
  now: Date,
  moved: readonly MovedMeeting[] = [],
): ForYouItem[] {
  const items: ForYouItem[] = moved.map((entry) => ({
    kind: 'moved',
    key: 'clash:' + entry.key,
    moved: entry,
  }));
  const overlap = core.nextOverlap(state, now);
  if (overlap) items.push({ kind: 'clash', key: 'clash:' + overlap.key, overlap });
  const { ask, offer } = assistant.view;
  if (ask?.routine) items.push({ kind: 'ask', key: 'ask:' + ask.routine.id, routine: ask.routine });
  const prepared = core.assistantOf(state).routines.prepared;
  for (const brief of [...assistant.currentBriefs(now)].sort((a, b) =>
    a.startsAt.localeCompare(b.startsAt),
  )) {
    const opened = prepared.some(
      (entry) =>
        entry.routineId === brief.routineId && entry.eventId === brief.eventId && entry.openedAt,
    );
    items.push({ kind: 'brief', key: 'brief:' + brief.id, brief, opened });
  }
  if (offer) items.push({ kind: 'offer', key: 'offer:' + offer.proposal.id, offer });
  for (const habit of core.habits(state, now))
    items.push({ kind: 'habit', key: 'habit:' + habit.key, habit });
  for (const reminder of core.dueReminders(state, now).slice(-6))
    items.push({ kind: 'due', key: 'due:' + reminder.id, reminder });
  for (const reminder of upcomingReminders(state, now).slice(0, 4))
    items.push({ kind: 'upcoming', key: 'upcoming:' + reminder.id, reminder });
  return items;
}

/** Keys that can light the dock dot. An upcoming reminder or a habit is not news. */
export const newsKeys = (items: readonly ForYouItem[]) =>
  items.flatMap((item) =>
    item.kind === 'upcoming' ||
    item.kind === 'habit' ||
    item.kind === 'moved' ||
    (item.kind === 'brief' && item.opened)
      ? []
      : [item.key],
  );

export const clashHeadline = ({ event, other }: Overlap) =>
  `${event.title} overlaps with ${other.title}`;

const short = (text: string, most: number) => {
  const line = text.replace(/\s+/g, ' ');
  return line.length > most ? line.slice(0, most - 1).trimEnd() + '…' : line;
};
export const habitHeadline = (habit: Habit) =>
  habit.kind === 'repeat'
    ? `You often ask “${short(habit.request, 60)}”`
    : `You usually open “${short(habit.title, 60)}” around now`;

export function itemHeadline(item: ForYouItem): string {
  if (item.kind === 'clash') return clashHeadline(item.overlap);
  if (item.kind === 'moved') return 'Meeting moved';
  if (item.kind === 'ask') return 'A question about ' + item.routine.title;
  if (item.kind === 'brief') return 'Brief ready for ' + item.brief.title;
  if (item.kind === 'offer') return item.offer.proposal.title;
  if (item.kind === 'habit') return habitHeadline(item.habit);
  return 'Reminder: ' + item.reminder.title;
}

/** What Home shows by the shape, the most useful first. */
export function homeItems(state: Workspace, assistant: Assistant, now = new Date()): ForYouItem[] {
  const order: ForYouItem['kind'][] = [
    'due',
    'brief',
    'clash',
    'ask',
    'offer',
    'habit',
    'upcoming',
  ];
  const soon = new Date(now.getTime() + 3 * 3_600_000).toISOString();
  return forYouItems(state, assistant, now)
    .filter((item) =>
      item.kind === 'upcoming'
        ? item.reminder.at <= soon
        : item.kind === 'habit' || newsKeys([item]).length > 0,
    )
    .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
}

export type FactStatus = 'current' | 'gone' | 'changed' | 'done';
export function factStatus(state: Workspace, fact: BriefFact): FactStatus {
  const { source } = fact;
  if (source.kind === 'task') {
    const task = state.tasks.find((entry) => entry.id === source.id);
    if (!task) return 'gone';
    if (core.briefExcerpt(task.title) !== fact.text) return 'changed';
    return task.done && fact.section !== 'agreed' ? 'done' : 'current';
  }
  const message = state.rooms
    .find((room) => room.id === source.roomId)
    ?.messages.find((entry) => entry.id === source.messageId);
  if (!message) return 'gone';
  return core.briefExcerpt(message.text) === fact.text ? 'current' : 'changed';
}

export interface SourceRef {
  kind: 'task' | 'event' | 'message' | 'room';
  /** `roomId|messageId` for a message. */
  id: string;
  label: string;
}
export function factSource(state: Workspace, fact: BriefFact): SourceRef | undefined {
  const { source } = fact;
  if (source.kind === 'task') {
    const task = state.tasks.find((entry) => entry.id === source.id);
    return task && { kind: 'task', id: task.id, label: task.title };
  }
  const room = state.rooms.find((entry) => entry.id === source.roomId);
  if (!room?.messages.some((entry) => entry.id === source.messageId)) return;
  return { kind: 'message', id: room.id + '|' + source.messageId, label: room.title };
}

const unique = (refs: (SourceRef | undefined)[]) =>
  [
    ...new Map(refs.flatMap((ref) => (ref ? [[ref.kind + ref.label, ref] as const] : []))).values(),
  ].slice(0, 8);

const eventRef = (state: Workspace, id: string | undefined): SourceRef | undefined => {
  const event = state.events.find((entry) => entry.id === id);
  return event && { kind: 'event', id: event.id, label: event.title };
};
const taskRef = (state: Workspace, id: string): SourceRef | undefined => {
  const task = state.tasks.find((entry) => entry.id === id);
  return task && { kind: 'task', id: task.id, label: task.title };
};

export interface Why {
  reason: string;
  sources: SourceRef[];
}
export function whyOf(state: Workspace, item: ForYouItem): Why | undefined {
  if (item.kind === 'offer') {
    const { subjects } = item.offer.proposal;
    return {
      reason: subjects.some((id) => sourceMessage(state, id))
        ? 'The model that answers in this conversation noticed it.'
        : 'Worked out on this computer.',
      sources: unique(
        subjects.map((id) => {
          const found = sourceMessage(state, id);
          return found
            ? {
                kind: 'message' as const,
                id: found.room.id + '|' + found.message.id,
                label: found.room.title,
              }
            : (taskRef(state, id) ?? eventRef(state, id));
        }),
      ),
    };
  }
  if (item.kind === 'brief') {
    return {
      reason: item.brief.reason,
      sources: unique([
        eventRef(state, item.brief.eventId),
        ...item.brief.facts.map((fact) => factSource(state, fact)),
      ]),
    };
  }
  if (item.kind === 'habit') {
    const { habit } = item;
    return {
      reason: `Seen on ${habit.days} days in the last four weeks, around ${habit.time}. This was worked out on this computer.`,
      sources: [{ kind: 'room', id: habit.roomId, label: habit.title }],
    };
  }
  if (item.kind !== 'ask') return;
  const { routine } = item;
  const { activity } = core.assistantOf(state);
  const evidence = new Set(routine.evidence);
  const seen = activity
    .filter((record) => evidence.has(record.id))
    .map((record) => {
      if (record.source === 'tasks' || record.source === 'connectors')
        return taskRef(state, record.id.replace(/\.(?:new|done)$/, ''));
      const room = state.rooms.find((entry) =>
        entry.messages.some((message) => message.id === record.id),
      );
      return room && { kind: 'room' as const, id: room.id, label: room.title };
    });
  const steps = routine.steps.map((step) => `“${step.title}” ${step.times} times`).join(', ');
  return {
    reason: steps ? `Before this meeting I noticed ${steps}.` : 'This meeting repeats.',
    sources: unique([eventRef(state, routine.next?.id), ...seen]),
  };
}

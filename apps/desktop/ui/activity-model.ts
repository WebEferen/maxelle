import * as core from '@maxelle/core';
import type { Brief, BriefFact, Overlap, Reminder, Workspace } from '@maxelle/core';
import type { AttentionCandidate, Routine } from '@maxelle/emotion';
import type { Assistant } from './assistant.js';
import { relativeTime } from './relative-time.js';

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
  | { kind: 'suggestion'; key: string; candidate: AttentionCandidate }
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
  const { ask, suggestion } = assistant.view;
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
  const candidate = suggestion?.candidate;
  if (candidate && (suggestion.channel === 'card' || suggestion.channel === 'notification'))
    items.push({ kind: 'suggestion', key: 'suggestion:' + candidate.id, candidate });
  for (const reminder of core.dueReminders(state, now).slice(-6))
    items.push({ kind: 'due', key: 'due:' + reminder.id, reminder });
  for (const reminder of upcomingReminders(state, now).slice(0, 4))
    items.push({ kind: 'upcoming', key: 'upcoming:' + reminder.id, reminder });
  return items;
}

/** Keys that can light the dock dot. An upcoming reminder is not news. */
export const newsKeys = (items: readonly ForYouItem[]) =>
  items.flatMap((item) =>
    item.kind === 'upcoming' || item.kind === 'moved' || (item.kind === 'brief' && item.opened)
      ? []
      : [item.key],
  );

export const clashHeadline = ({ event, other }: Overlap) =>
  `${event.title} overlaps with ${other.title}`;

export function itemHeadline(item: ForYouItem): string {
  if (item.kind === 'clash') return clashHeadline(item.overlap);
  if (item.kind === 'moved') return 'Meeting moved';
  if (item.kind === 'ask') return 'A question about ' + item.routine.title;
  if (item.kind === 'brief') return 'Brief ready for ' + item.brief.title;
  if (item.kind === 'suggestion') return item.candidate.title;
  return 'Reminder: ' + item.reminder.title;
}

/** The single line Home shows, or an empty string. */
export function waitingLine(state: Workspace, assistant: Assistant, now = new Date()): string {
  const items = forYouItems(state, assistant, now);
  const waiting = items.filter((item) => newsKeys([item]).length);
  const first =
    waiting.find((item) => item.kind === 'brief') ??
    waiting.find((item) => item.kind === 'clash') ??
    waiting.find((item) => item.kind === 'ask') ??
    waiting[0];
  if (!first) return '';
  const more = waiting.length - 1;
  const when = first.kind === 'brief' ? ' · ' + relativeTime(first.brief.startsAt, now) : '';
  return itemHeadline(first) + when + (more ? ` · ${more} more` : '');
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
  if (item.kind === 'suggestion') {
    const { candidate } = item;
    return {
      reason: candidate.reason,
      sources: unique([
        eventRef(state, candidate.eventId),
        ...candidate.taskIds.map((id) => taskRef(state, id)),
      ]),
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

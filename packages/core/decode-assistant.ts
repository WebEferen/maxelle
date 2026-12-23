import {
  assistantLimits,
  createAssistant,
  type AssistantState,
  type Brief,
  type BriefSource,
  type MemoryScope,
} from './assistant.js';

type Raw = Record<string, unknown>;
const kinds = {
  source: ['calendar', 'tasks', 'threads', 'actions', 'connectors'],
  signal: ['tasks', 'threads', 'actions', 'connectors'],
  energy: ['neutral', 'low-energy', 'open-to-ideas'],
} as const;

function invalid(field: string): never {
  throw new Error(`Invalid workspace field: assistant.${field}.`);
}
function object(value: unknown, field: string): Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Raw)
    : invalid(field);
}
function text(value: unknown, field: string, max: number): string {
  return typeof value === 'string' && value.length <= max ? value : invalid(field);
}
const id = (value: unknown, field: string) => {
  const result = text(value, field, 128);
  return /^[a-zA-Z0-9._-]+$/.test(result) ? result : invalid(field);
};
const bool = (value: unknown, field: string) =>
  typeof value === 'boolean' ? value : invalid(field);
function instant(value: unknown, field: string): string {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) && new Date(time).toISOString() === value
    ? (value as string)
    : invalid(field);
}
const maybeInstant = (value: unknown, field: string) => (value === '' ? '' : instant(value, field));
const maybeClock = (value: unknown, field: string) =>
  typeof value === 'string' && /^(?:|(?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)
    ? value
    : invalid(field);
function oneOf<const T extends string>(value: unknown, options: readonly T[], field: string): T {
  return options.find((option) => option === value) ?? invalid(field);
}
function list<T>(value: unknown, field: string, max: number, read: (item: Raw) => T): T[] {
  if (!Array.isArray(value) || value.length > max) return invalid(field);
  return value.map((item) => read(object(item, field)));
}

function scope(value: unknown): MemoryScope {
  const v = object(value, 'memory.scope');
  const kind = oneOf(v.kind, ['user', 'team', 'agent', 'group', 'room'], 'memory.scope');
  return kind === 'agent' || kind === 'group' || kind === 'room'
    ? { kind, id: id(v.id, 'memory.scope') }
    : { kind };
}
function source(value: unknown): BriefSource {
  const v = object(value, 'brief.source');
  return oneOf(v.kind, ['task', 'message'], 'brief.source') === 'task'
    ? { kind: 'task', id: id(v.id, 'brief.source') }
    : {
        kind: 'message',
        roomId: id(v.roomId, 'brief.source'),
        messageId: id(v.messageId, 'brief.source'),
      };
}
function brief(v: Raw): Brief {
  return {
    id: id(v.id, 'brief.id'),
    routineId: id(v.routineId, 'brief.routineId'),
    eventId: id(v.eventId, 'brief.eventId'),
    title: text(v.title, 'brief.title', 500),
    startsAt: instant(v.startsAt, 'brief.startsAt'),
    createdAt: instant(v.createdAt, 'brief.createdAt'),
    reason: text(v.reason, 'brief.reason', 1000),
    method: oneOf(v.method, ['local-model', 'rules'], 'brief.method'),
    facts: list(v.facts, 'brief.facts', 24, (fact) => ({
      section: oneOf(fact.section, ['agreed', 'open', 'next'], 'brief.section'),
      text: text(fact.text, 'brief.text', 500),
      source: source(fact.source),
    })),
  };
}

export function decodeAssistant(value: unknown): AssistantState {
  const v = object(value, 'state');
  const routines = object(v.routines, 'routines');
  const attention = object(v.attention, 'attention');
  const consents = object(v.consents, 'consents');
  const sources = Array.isArray(routines.sources) ? routines.sources : invalid('routines.sources');
  const { deliveries } = attention;
  return {
    ...createAssistant(),
    onboardedAt: maybeInstant(v.onboardedAt, 'onboardedAt'),
    localModel: text(v.localModel, 'localModel', 160),
    consents: {
      cloudMemory: bool(consents.cloudMemory, 'consents.cloudMemory'),
      ...(consents.agentMemory === undefined
        ? {}
        : { agentMemory: bool(consents.agentMemory, 'consents.agentMemory') }),
      ...(consents.browserControl === undefined
        ? {}
        : { browserControl: bool(consents.browserControl, 'consents.browserControl') }),
      ...(consents.computerControl === undefined
        ? {}
        : { computerControl: bool(consents.computerControl, 'consents.computerControl') }),
      ...(consents.cloudControl === undefined
        ? {}
        : { cloudControl: bool(consents.cloudControl, 'consents.cloudControl') }),
      ...(consents.openItems === undefined
        ? {}
        : { openItems: bool(consents.openItems, 'consents.openItems') }),
    },
    routines: {
      enabled: bool(routines.enabled, 'routines.enabled'),
      sources: sources.map((item) => oneOf(item, kinds.source, 'routines.sources')),
      answers: list(routines.answers, 'routines.answers', 200, (r) => ({
        routineId: id(r.routineId, 'routines.answers'),
        label: text(r.label, 'routines.answers', 500),
        answer: oneOf(r.answer, ['allow', 'decline'], 'routines.answers'),
        at: instant(r.at, 'routines.answers'),
        expiresAt: maybeInstant(r.expiresAt, 'routines.answers'),
      })),
      asks: list(routines.asks, 'routines.asks', 200, (r) => ({
        routineId: id(r.routineId, 'routines.asks'),
        eventId: id(r.eventId, 'routines.asks'),
        at: instant(r.at, 'routines.asks'),
      })),
      prepared: list(routines.prepared, 'routines.prepared', 200, (r) => ({
        routineId: id(r.routineId, 'routines.prepared'),
        eventId: id(r.eventId, 'routines.prepared'),
        revision: text(r.revision, 'routines.prepared', 20000),
        startsAt: instant(r.startsAt, 'routines.prepared'),
        at: instant(r.at, 'routines.prepared'),
        openedAt: maybeInstant(r.openedAt, 'routines.prepared'),
      })),
      ratings: list(routines.ratings, 'routines.ratings', 200, (r) => ({
        routineId: id(r.routineId, 'routines.ratings'),
        eventId: id(r.eventId, 'routines.ratings'),
        at: instant(r.at, 'routines.ratings'),
        ...(r.useful === undefined ? {} : { useful: bool(r.useful, 'routines.ratings') }),
        ...(r.timing === undefined
          ? {}
          : { timing: oneOf(r.timing, ['early', 'good', 'late'], 'routines.ratings') }),
      })),
    },
    attention: {
      enabled: bool(attention.enabled, 'attention.enabled'),
      notifications: bool(attention.notifications, 'attention.notifications'),
      energy: oneOf(attention.energy, kinds.energy, 'attention.energy'),
      energyUntil: maybeInstant(attention.energyUntil, 'attention.energyUntil'),
      focusUntil: maybeInstant(attention.focusUntil, 'attention.focusUntil'),
      quietStart: maybeClock(attention.quietStart, 'attention.quietStart'),
      quietEnd: maybeClock(attention.quietEnd, 'attention.quietEnd'),
      history: list(attention.history, 'attention.history', 200, (r) => ({
        id: text(r.id, 'attention.history', 400),
        kind: oneOf(r.kind, ['meeting-prep', 'task-review'], 'attention.history'),
        shownAt: instant(r.shownAt, 'attention.history'),
        channel: oneOf(r.channel, ['card', 'notification'], 'attention.history'),
        ...(r.response === undefined
          ? {}
          : { response: oneOf(r.response, ['accept', 'dismiss', 'snooze'], 'attention.history') }),
        ...(r.respondedAt === undefined
          ? {}
          : { respondedAt: instant(r.respondedAt, 'attention.history') }),
      })),
      ...(deliveries === undefined
        ? {}
        : {
            deliveries: Array.isArray(deliveries)
              ? deliveries.slice(-10).map((at) => instant(at, 'attention.deliveries'))
              : invalid('attention.deliveries'),
          }),
    },
    activity: list(v.activity, 'activity', assistantLimits.activity, (r) => ({
      id: text(r.id, 'activity.id', 200),
      source: oneOf(r.source, kinds.signal, 'activity.source'),
      title: text(r.title, 'activity.title', 200),
      at: instant(r.at, 'activity.at'),
    })),
    memory: list(v.memory, 'memory', assistantLimits.memory, (r) => {
      const origin = object(r.origin, 'memory.origin');
      return {
        id: id(r.id, 'memory.id'),
        scope: scope(r.scope),
        text: text(r.text, 'memory.text', 600),
        status: oneOf(r.status, ['confirmed', 'inferred'], 'memory.status'),
        origin: {
          kind: oneOf(
            origin.kind,
            ['you', 'agent', 'answer', 'routine', 'onboarding'],
            'memory.origin',
          ),
          label: text(origin.label, 'memory.origin', 600),
          ref: text(origin.ref, 'memory.origin', 128),
        },
        createdAt: instant(r.createdAt, 'memory.createdAt'),
        updatedAt: instant(r.updatedAt, 'memory.updatedAt'),
      };
    }),
    briefs: list(v.briefs, 'briefs', assistantLimits.briefs, brief),
    actions: list(v.actions, 'actions', assistantLimits.actions, (r) => ({
      id: id(r.id, 'actions.id'),
      kind: oneOf(r.kind, ['asked', 'prepared', 'discarded', 'suggested', 'moved'], 'actions.kind'),
      title: text(r.title, 'actions.title', 600),
      reason: text(r.reason, 'actions.reason', 1000),
      data: (Array.isArray(r.data) && r.data.length <= 24 ? r.data : invalid('actions.data')).map(
        (item) => text(item, 'actions.data', 600),
      ),
      at: instant(r.at, 'actions.at'),
    })),
    ...(v.keptOverlaps === undefined
      ? {}
      : {
          keptOverlaps: Array.isArray(v.keptOverlaps)
            ? v.keptOverlaps.slice(-50).map((key) => text(key, 'keptOverlaps', 400))
            : invalid('keptOverlaps'),
        }),
    ...(v.quietHabits === undefined
      ? {}
      : {
          quietHabits: Array.isArray(v.quietHabits)
            ? v.quietHabits.slice(-50).map((key) => text(key, 'quietHabits', 700))
            : invalid('quietHabits'),
        }),
  };
}

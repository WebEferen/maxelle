import { proactiveKeep, type Proactive } from './proactive.js';

type Raw = Record<string, unknown>;
const sources = [
  'place',
  'motion',
  'device',
  'app',
  'connectors',
  'completions',
  'conversations',
] as const;
const kinds = [
  'brief',
  'review',
  'reply',
  'loop',
  'place',
  'move',
  'lighten',
  'focus',
  'automate',
  'digest',
] as const;

function invalid(field: string): never {
  throw new Error(`Invalid workspace field: proactive.${field}.`);
}
const object = (value: unknown, field: string): Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Raw)
    : invalid(field);
const text = (value: unknown, field: string, max = 800): string =>
  typeof value === 'string' && value.length <= max ? value : invalid(field);
const bool = (value: unknown, field: string) =>
  typeof value === 'boolean' ? value : invalid(field);
function instant(value: unknown, field: string): string {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) && new Date(time).toISOString() === value
    ? (value as string)
    : invalid(field);
}
const shaped = (pattern: RegExp) => (value: unknown, field: string) =>
  typeof value === 'string' && pattern.test(value) ? value : invalid(field);
const date = shaped(/^\d{4}-\d\d-\d\d$/);
const clock = shaped(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const maybeDate = (value: unknown, field: string) => (value === '' ? '' : date(value, field));
const oneOf = <const T extends string>(value: unknown, options: readonly T[], field: string): T =>
  options.find((option) => option === value) ?? invalid(field);
function list<T>(value: unknown, field: string, max: number, read: (item: Raw) => T): T[] {
  if (!Array.isArray(value) || value.length > max) return invalid(field);
  return value.map((item) => read(object(item, field)));
}

export function decodeProactive(value: unknown): Proactive {
  const v = object(value, 'state');
  if (v.version !== 1) return invalid('version');
  return {
    version: 1,
    consents: list(v.consents, 'consents', 16, (r) => ({
      source: oneOf(r.source, sources, 'consents.source'),
      on: bool(r.on, 'consents.on'),
      at: instant(r.at, 'consents.at'),
    })),
    signals: list(v.signals, 'signals', proactiveKeep.signals, (r) => ({
      id: text(r.id, 'signals.id', 128),
      at: instant(r.at, 'signals.at'),
      day: date(r.day, 'signals.day'),
      time: clock(r.time, 'signals.time'),
      source: oneOf(r.source, ['completions', 'connectors'], 'signals.source'),
      ref: text(r.ref, 'signals.ref', 256),
      ...(r.title === undefined ? {} : { title: text(r.title, 'signals.title', 120) }),
    })),
    loops: list(v.loops, 'loops', proactiveKeep.loops, (r) => ({
      id: text(r.id, 'loops.id'),
      kind: oneOf(r.kind, ['promise', 'reply', 'waiting', 'unfinished'], 'loops.kind'),
      title: text(r.title, 'loops.title', 120),
      source: oneOf(r.source, sources, 'loops.source'),
      ref: text(r.ref, 'loops.ref', 256),
      watch: text(r.watch, 'loops.watch', 256),
      due: maybeDate(r.due, 'loops.due'),
      dueQuote: text(r.dueQuote, 'loops.dueQuote', 60),
      status: oneOf(r.status, ['open', 'nudged', 'closed', 'expired', 'dismissed'], 'loops.status'),
      nudges: Number.isSafeInteger(r.nudges) ? (r.nudges as number) : invalid('loops.nudges'),
      closedBy: text(r.closedBy, 'loops.closedBy', 256),
      createdAt: instant(r.createdAt, 'loops.createdAt'),
      updatedAt: instant(r.updatedAt, 'loops.updatedAt'),
    })),
    outcomes: list(v.outcomes, 'outcomes', proactiveKeep.outcomes, (r) => {
      const context = object(r.context, 'outcomes.context');
      return {
        id: text(r.id, 'outcomes.id'),
        kind: oneOf(r.kind, kinds, 'outcomes.kind'),
        at: instant(r.at, 'outcomes.at'),
        day: date(r.day, 'outcomes.day'),
        context: {
          part: oneOf(context.part, ['night', 'morning', 'afternoon', 'evening'], 'outcomes.part'),
          weekend: bool(context.weekend, 'outcomes.weekend'),
          place: text(context.place, 'outcomes.place', 40),
          busy: bool(context.busy, 'outcomes.busy'),
        },
        channel: oneOf(r.channel, ['card', 'notification'], 'outcomes.channel'),
        ...(r.response === undefined
          ? {}
          : {
              response: oneOf(
                r.response,
                ['accepted', 'dismissed', 'undone', 'later'],
                'outcomes.response',
              ),
            }),
        ...(r.respondedAt === undefined
          ? {}
          : { respondedAt: instant(r.respondedAt, 'outcomes.respondedAt') }),
        ...(r.respondedDay === undefined
          ? {}
          : { respondedDay: date(r.respondedDay, 'outcomes.respondedDay') }),
        ...(r.sources === undefined
          ? {}
          : {
              sources: (Array.isArray(r.sources) && r.sources.length <= sources.length
                ? r.sources
                : invalid('outcomes.sources')
              ).map((item) => oneOf(item, sources, 'outcomes.sources')),
            }),
        ...(r.missed === undefined
          ? {}
          : {
              missed: Number.isSafeInteger(r.missed)
                ? (r.missed as number)
                : invalid('outcomes.missed'),
            }),
      };
    }),
    pins: list(v.pins, 'pins', proactiveKeep.pins, (r) => ({
      kind: oneOf(r.kind, kinds, 'pins.kind'),
      level: r.level === null ? null : oneOf(r.level, ['suggest', 'prepare', 'approve'], 'pins'),
      at: instant(r.at, 'pins.at'),
    })),
    forgotten: list(v.forgotten, 'forgotten', proactiveKeep.forgotten, (r) => ({
      scope: oneOf(r.scope, ['source', 'kind', 'record'], 'forgotten.scope'),
      key: text(r.key, 'forgotten.key'),
      at: instant(r.at, 'forgotten.at'),
    })),
    muted: list(v.muted, 'muted', proactiveKeep.muted, (r) => ({
      key: text(r.key, 'muted.key'),
      at: instant(r.at, 'muted.at'),
    })),
  };
}

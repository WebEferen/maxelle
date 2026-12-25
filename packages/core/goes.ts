import type { CalendarEvent, EventGoes, GoesCopy, GoesService, Workspace } from './types.js';

export const goesServices = ['apple', 'google'] as const;
/** The device that marked an event writes it at once. Another one waits this long for it. */
export const writerGrace = 2 * 60_000;
const most = 2000;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
const short = (value: unknown, max: number) =>
  typeof value === 'string' && value.length <= max ? value : '';

export const copySignature = ({
  title,
  date,
  start,
  end,
}: Pick<CalendarEvent, 'title' | 'date' | 'start' | 'end'>) =>
  `${date} ${start}-${end} ${title.replace(/\s+/g, ' ').trim()}`;

function copyOf(value: unknown): GoesCopy | undefined {
  const v = record(value);
  const [by, was, ref] = [short(v.by, 64), short(v.was, 600), short(v.ref, 300)];
  return by && was ? { by, was, ...(ref ? { ref } : {}) } : undefined;
}

/** A broken entry is left out, and the workspace still opens. */
export function decodeGoes(value: unknown): EventGoes[] {
  if (!Array.isArray(value)) return [];
  const found = new Map<string, EventGoes>();
  for (const entry of value) {
    const v = record(entry);
    const id = short(v.id, 200);
    const at = short(v.at, 40);
    if (!id || Number.isNaN(Date.parse(at))) continue;
    const appleCopy = copyOf(v.appleCopy);
    const googleCopy = copyOf(v.googleCopy);
    found.set(id, {
      id,
      at,
      ...(typeof v.apple === 'boolean' ? { apple: v.apple } : {}),
      ...(typeof v.google === 'boolean' ? { google: v.google } : {}),
      ...(appleCopy ? { appleCopy } : {}),
      ...(googleCopy ? { googleCopy } : {}),
    });
  }
  return [...found.values()].slice(-most);
}

export const goesOf = (state: Workspace, id: string) => state.goes?.find((one) => one.id === id);

function put(state: Workspace, next: EventGoes): Workspace {
  const rest = (state.goes ?? []).filter(({ id }) => id !== next.id);
  const copied = !!next.appleCopy || !!next.googleCopy;
  const empty = next.apple === undefined && next.google === undefined && !copied;
  // Of a removed event only a copy that is still out there is worth remembering.
  const spent = !copied && !state.events.some(({ id }) => id === next.id);
  return { ...state, goes: empty || spent ? rest : [...rest, next] };
}

export function markGoes(
  state: Workspace,
  id: string,
  marks: Partial<Record<GoesService, boolean>>,
  at: string,
): Workspace {
  const before = goesOf(state, id);
  if (goesServices.every((one) => marks[one] === undefined || marks[one] === before?.[one]))
    return state;
  return put(state, { ...before, ...marks, id, at });
}

/** Notes the copy a device made, or that it is gone. */
export function noteCopy(
  state: Workspace,
  id: string,
  service: GoesService,
  copy: GoesCopy | null,
): Workspace {
  const before = goesOf(state, id);
  const key = `${service}Copy` as const;
  const had = before?.[key];
  if (copy ? had?.by === copy.by && had.was === copy.was && had.ref === copy.ref : !had)
    return state;
  const next: EventGoes = { ...(before ?? { id, at: new Date(0).toISOString() }) };
  if (copy) next[key] = copy;
  else delete next[key];
  return put(state, next);
}

/** What stays of the record when its event is removed: the copies somebody still has to remove. */
export function unlinkGoes(goes: readonly EventGoes[], id: string): EventGoes[] {
  return goes.flatMap((one) => {
    if (one.id !== id) return [one];
    return one.appleCopy || one.googleCopy ? [{ ...one, apple: false, google: false }] : [];
  });
}

/** Gives events that are new in `after` the marks that new events get on this device. */
export function markNewEvents(
  before: Workspace,
  after: Workspace,
  marks: Partial<Record<GoesService, boolean>>,
  at: string,
): Workspace {
  if (before.events === after.events) return after;
  const known = new Set(before.events.map(({ id }) => id));
  return after.events.reduce((state, { id }) => {
    if (known.has(id)) return state;
    const has = goesOf(state, id);
    const missing = goesServices.flatMap((one) =>
      marks[one] !== undefined && has?.[one] === undefined ? [[one, marks[one]] as const] : [],
    );
    return markGoes(state, id, Object.fromEntries(missing), at);
  }, after);
}

/** Coming events nobody said anything about for this service. */
export const unmarkedComing = (state: Workspace, service: GoesService, today: string) =>
  state.events.filter(
    ({ id, date }) => date >= today && goesOf(state, id)?.[service] === undefined,
  );

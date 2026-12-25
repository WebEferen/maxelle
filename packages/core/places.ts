import { newId } from './index.js';
import type { Workspace } from './types.js';

/** A place the person named. It has no field for coordinates or an address. */
export interface Place {
  id: string;
  name: string;
  createdAt: string;
  /** Some phone of the person knows where it is. The point itself stays on that phone. */
  located?: true;
}
export type PlaceRemind = 'arrive' | 'leave';
export type PlaceKind = 'task' | 'event';
/** A record of its own, so that an older version cannot cut it out of a task and sync that. */
export interface PlaceLink {
  kind: PlaceKind;
  recordId: string;
  placeId: string;
  remind?: PlaceRemind;
  travelMinutes?: number;
}
export interface PlaceChoice {
  name: string;
  remind?: PlaceRemind | undefined;
}

export const placeNameLimit = 40;

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export const placeNamed = (state: Workspace, name: string): Place | undefined =>
  state.places?.find((place) => same(place.name, name));

export function recordPlace(
  state: Workspace,
  kind: PlaceKind,
  recordId: string,
): { place: Place; link: PlaceLink } | undefined {
  const link = state.placeLinks?.find((l) => l.kind === kind && l.recordId === recordId);
  const place = link && state.places?.find(({ id }) => id === link.placeId);
  return place && { place, link };
}

function cleanName(name: string): string {
  const result = name.replace(/\s+/g, ' ').trim();
  if (!result) throw new Error('Enter a name for the place.');
  if (result.length > placeNameLimit)
    throw new Error(`A place name can contain up to ${placeNameLimit} characters.`);
  return result;
}

/** Puts a task or an event at a place, which is made when the name is new. No name takes it off. */
export function setPlaceOf(
  state: Workspace,
  kind: PlaceKind,
  recordId: string,
  choice?: PlaceChoice,
  now = new Date(),
): Workspace {
  if (!(kind === 'task' ? state.tasks : state.events).some(({ id }) => id === recordId))
    throw new Error('Item not found.');
  const before = recordPlace(state, kind, recordId);
  const others = (state.placeLinks ?? []).filter((l) => l.kind !== kind || l.recordId !== recordId);
  if (!choice?.name.trim()) return before ? { ...state, placeLinks: others } : state;
  const name = cleanName(choice.name);
  // Two devices can each make a place of one name, so the one already linked stays.
  const known = before && same(before.place.name, name) ? before.place : placeNamed(state, name);
  const place = known ?? { id: newId(), name, createdAt: now.toISOString() };
  const travel = before?.link.travelMinutes;
  const link: PlaceLink = {
    kind,
    recordId,
    placeId: place.id,
    ...(choice.remind ? { remind: choice.remind } : {}),
    ...(travel === undefined ? {} : { travelMinutes: travel }),
  };
  return {
    ...state,
    places: known ? (state.places ?? []) : [...(state.places ?? []), place],
    placeLinks: [...others, link],
  };
}

export function renamePlace(state: Workspace, id: string, name: string): Workspace {
  const next = cleanName(name);
  const taken = placeNamed(state, next);
  if (taken && taken.id !== id) throw new Error('You already have a place with this name.');
  return {
    ...state,
    places: (state.places ?? []).map((place) =>
      place.id === id ? { ...place, name: next } : place,
    ),
  };
}

/** Tasks and events stay, without the place. */
export function removePlace(state: Workspace, id: string): Workspace {
  return {
    ...state,
    places: (state.places ?? []).filter((place) => place.id !== id),
    placeLinks: (state.placeLinks ?? []).filter((link) => link.placeId !== id),
  };
}

export function markPlaceLocated(state: Workspace, id: string): Workspace {
  if (!state.places?.some((place) => place.id === id && !place.located)) return state;
  return {
    ...state,
    places: state.places.map((place) => (place.id === id ? { ...place, located: true } : place)),
  };
}

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(value);
const entries = (value: unknown): Record<string, unknown>[] => {
  if (!Array.isArray(value)) throw new Error('Invalid workspace field: places.');
  return value.filter(
    (entry): entry is Record<string, unknown> => typeof entry === 'object' && entry !== null,
  );
};

/** Only the known fields come through, so a stray coordinate is never saved or synced. */
export function decodePlaces(value: unknown): Place[] {
  const found = new Map<string, Place>();
  for (const { id, name, createdAt, located } of entries(value)) {
    if (!identifier(id) || typeof name !== 'string' || typeof createdAt !== 'string') continue;
    const trimmed = name.slice(0, placeNameLimit);
    if (!trimmed.trim()) continue;
    found.set(id, {
      id,
      name: trimmed,
      createdAt,
      ...(located === true ? { located: true as const } : {}),
    });
  }
  return [...found.values()];
}

/** Drops the links whose place, task or event is gone. */
export function decodePlaceLinks(
  value: unknown,
  places: ReadonlySet<string>,
  records: Record<PlaceKind, ReadonlySet<string>>,
): PlaceLink[] {
  const found = new Map<string, PlaceLink>();
  for (const { kind, recordId, placeId, remind, travelMinutes } of entries(value)) {
    if ((kind !== 'task' && kind !== 'event') || !identifier(recordId) || !identifier(placeId))
      continue;
    if (!places.has(placeId) || !records[kind].has(recordId)) continue;
    found.set(`${kind}:${recordId}`, {
      kind,
      recordId,
      placeId,
      ...(remind === 'arrive' || remind === 'leave' ? { remind } : {}),
      ...(typeof travelMinutes === 'number' &&
      Number.isInteger(travelMinutes) &&
      travelMinutes > 0 &&
      travelMinutes <= 1440
        ? { travelMinutes }
        : {}),
    });
  }
  return [...found.values()];
}

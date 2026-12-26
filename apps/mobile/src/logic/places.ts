import {
  markPlaceLocated,
  removePlace,
  renamePlace,
  type PlaceKind,
  type PlaceRemind,
  type Workspace,
} from '@maxelle/core';
import type { Access } from './permissions.js';

export interface Point {
  latitude: number;
  longitude: number;
  radius: number;
}
export interface Found {
  latitude: number;
  longitude: number;
  /** What the system made of the address, for the person to check. */
  label: string;
}
export type MapApp = 'apple' | 'google' | 'waze';
export const mapApps: Record<MapApp, string> = {
  apple: 'Apple Maps',
  google: 'Google Maps',
  waze: 'Waze',
};
export interface Nearby {
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  phone?: string;
  url?: string;
}
export interface PlaceAlarm extends Point {
  id: string;
  kind: PlaceKind;
  recordId: string;
  title: string;
  body: string;
  on: PlaceRemind;
}

export interface PlacesPlatform {
  system: 'ios' | 'android' | 'web';
  /** False where the system cannot remind at a place. */
  reminds: boolean;
  /** Encrypted, on this phone only. */
  vault: {
    read(): Promise<string | null>;
    write(value: string): Promise<void>;
    erase(): Promise<void>;
  };
  permission(): Promise<Access>;
  ask(): Promise<boolean>;
  here(): Promise<{ latitude: number; longitude: number; accuracy: number }>;
  find(address: string): Promise<Found | undefined>;
  /** Absent where the system has no place search without a key. */
  nearby?(query: string, latitude: number, longitude: number): Promise<Nearby[]>;
  /** The reminders of places the system still watches. */
  pending(): Promise<string[]>;
  add(alarm: PlaceAlarm): Promise<void>;
  cancel(ids: string[]): Promise<void>;
  open(url: string): Promise<void>;
}

/** Below the 20 regions iOS watches for an app, and apart from the timed reminders. */
export const placeLimit = 15;
export const defaultRadius = 200;
/** An area cannot be told apart from a place when the phone only knows roughly where it is. */
export const roughest = 500;
export const radiusFor = (accuracy: number) =>
  Math.min(roughest, Math.max(150, Math.round(accuracy)));

export function directions(app: MapApp, { latitude, longitude }: Point): string {
  const to = `${latitude.toFixed(6)},${longitude.toFixed(6)}`;
  if (app === 'apple') return `https://maps.apple.com/directions?destination=${to}&mode=driving`;
  if (app === 'waze') return `https://waze.com/ul?ll=${to}&navigate=yes`;
  return `https://www.google.com/maps/dir/?api=1&destination=${to}&travelmode=driving&dir_action=navigate`;
}

const two = (value: number) => String(value).padStart(2, '0');

/** Every reminder a place could give, the soonest due first and those without a date last. */
export function placeReminders(
  workspace: Workspace,
  points: Readonly<Record<string, Point>>,
  now: Date,
  hideTitles: boolean,
): (PlaceAlarm & { trigger: string })[] {
  const today = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
  const time = `${two(now.getHours())}:${two(now.getMinutes())}`;
  const found: (PlaceAlarm & { trigger: string; due: string })[] = [];
  for (const { kind, recordId, placeId, remind } of workspace.placeLinks ?? []) {
    if (!remind) continue;
    const place = workspace.places?.find(({ id }) => id === placeId);
    const point = points[placeId];
    if (!place || !point) continue;
    let title: string;
    let due: string;
    if (kind === 'task') {
      const task = workspace.tasks.find(({ id }) => id === recordId);
      if (!task || task.done) continue;
      title = task.title;
      due = (task.date || '9999') + (task.time || '99');
    } else {
      const event = workspace.events.find(({ id }) => id === recordId);
      if (!event || event.date < today || (event.date === today && event.end <= time)) continue;
      title = event.title;
      due = event.date + event.start;
    }
    const { latitude, longitude, radius } = point;
    found.push({
      id: `place:${kind}:${recordId}`,
      kind,
      recordId,
      latitude,
      longitude,
      radius,
      on: remind,
      title: hideTitles ? 'Reminder' : title,
      body: hideTitles
        ? 'Open Maxelle to see it.'
        : remind === 'arrive'
          ? `You are at ${place.name}.`
          : `You left ${place.name}.`,
      trigger: [placeId, remind, latitude, longitude, radius].join('|'),
      due,
    });
  }
  return found
    .sort((a, b) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id))
    .map(({ due: _, ...alarm }) => alarm);
}

interface Kept {
  points: Record<string, Point>;
  mapApp?: MapApp;
  /** What was given to the system, to see which reminders it has delivered since. */
  planned: Record<string, { trigger: string; content: string }>;
  /** Delivered once. They come back only when the place or the choice changes. */
  fired: Record<string, string>;
}
export interface PlacesView {
  points: Readonly<Record<string, Point>>;
  mapApp?: MapApp | undefined;
  /** Reminders that wait because the phone watches no more places at once. */
  waiting: number;
}
interface Store {
  view: { status: string; workspace: Workspace };
  update(change: (workspace: Workspace) => Workspace): Promise<unknown>;
}

export function createPlaces(
  platform: PlacesPlatform,
  store: Store,
  hideTitles: () => boolean,
  now = () => new Date(),
) {
  let kept: Kept | undefined;
  let view: PlacesView = { points: {}, waiting: 0 };
  let waiting = 0;
  const listeners = new Set<() => void>();
  const publish = () => {
    view = { points: kept?.points ?? {}, mapApp: kept?.mapApp, waiting };
    for (const listener of listeners) listener();
  };

  let queue: Promise<unknown> = Promise.resolve();
  /** One change of the vault at a time, and none before it could be read. */
  function change<T>(work: (data: Kept) => Promise<T>): Promise<T> {
    const next = queue.then(async () => {
      if (!kept) {
        const saved = await platform.vault.read();
        const data = saved ? (JSON.parse(saved) as Partial<Kept>) : {};
        kept = { points: {}, planned: {}, fired: {}, ...data };
      }
      const before = JSON.stringify(kept);
      const result = await work(kept);
      if (kept && JSON.stringify(kept) !== before) await platform.vault.write(JSON.stringify(kept));
      publish();
      return result;
    });
    queue = next.catch(() => {});
    return next;
  }

  async function plan(data: Kept): Promise<void> {
    if (store.view.status !== 'ready') return;
    const { workspace } = store.view;
    const known = new Set(workspace.places?.map((place) => place.id));
    data.points = Object.fromEntries(Object.entries(data.points).filter(([id]) => known.has(id)));
    if (!platform.reminds) return;
    const pending = new Set(await platform.pending());
    const allowed = (await platform.permission()) === 'on';
    for (const [id, { trigger }] of Object.entries(data.planned))
      if (allowed && !pending.has(id)) data.fired[id] = trigger;
    const all = placeReminders(workspace, data.points, now(), hideTitles());
    const triggers = new Map(all.map((alarm) => [alarm.id, alarm.trigger]));
    const stale = new Set([...pending, ...Object.keys(data.planned)]);
    for (const [id, trigger] of Object.entries(data.fired))
      if (triggers.get(id) !== trigger) {
        delete data.fired[id];
        stale.add(id);
      }
    const open = all.filter(({ id }) => !data.fired[id]);
    const wanted = workspace.settings.notifications && allowed ? open.slice(0, placeLimit) : [];
    waiting = Math.max(0, open.length - placeLimit);
    for (const { id } of wanted) stale.delete(id);
    for (const id of Object.keys(data.fired)) stale.delete(id);
    if (stale.size) await platform.cancel([...stale]);
    const planned: Kept['planned'] = {};
    for (const { trigger, ...alarm } of wanted) {
      const content = `${alarm.title}\n${alarm.body}`;
      const before = data.planned[alarm.id];
      if (!pending.has(alarm.id) || before?.trigger !== trigger || before.content !== content)
        await platform.add(alarm);
      planned[alarm.id] = { trigger, content };
    }
    data.planned = planned;
  }
  const replan = () => change(plan).catch(() => {});

  return {
    platform,
    snapshot: () => view,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    replan,
    async setPoint(placeId: string, point: Point): Promise<void> {
      await change(async (data) => {
        data.points = { ...data.points, [placeId]: point };
      });
      await store.update((workspace) => markPlaceLocated(workspace, placeId));
      await replan();
    },
    async setMapApp(mapApp: MapApp): Promise<void> {
      await change(async (data) => {
        data.mapApp = mapApp;
      });
    },
    async rename(id: string, name: string): Promise<void> {
      await store.update((workspace) => renamePlace(workspace, id, name));
      await replan();
    },
    async remove(id: string): Promise<void> {
      await store.update((workspace) => removePlace(workspace, id));
      await replan();
    },
    /** Every place with its points, what the system watches for them, and the key of the file. */
    async eraseAll(): Promise<void> {
      await change(async () => {
        const ids = platform.reminds ? await platform.pending() : [];
        const all = [...new Set([...ids, ...Object.keys(kept!.fired)])];
        if (all.length) await platform.cancel(all);
        await platform.vault.erase();
        kept = undefined;
        waiting = 0;
      });
      await store.update((workspace) =>
        (workspace.places ?? []).reduce((next, place) => removePlace(next, place.id), workspace),
      );
    },
  };
}
export type Places = ReturnType<typeof createPlaces>;

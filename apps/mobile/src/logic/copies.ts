/**
 * Writes the marked events to the calendars of this phone. A copy is changed and removed only by the
 * device that made it, because no id of a calendar is the same on every device.
 */
import {
  copySignature,
  goesOf,
  goesServices,
  newId,
  noteCopy,
  writerGrace,
  type EventGoes,
  type GoesService,
} from '@maxelle/core';
import { dayKey } from './views.js';
import type { PhoneStore, Storage } from './store.js';

export type Permission = 'granted' | 'denied' | 'undetermined';
export interface CalendarEntry {
  title: string;
  start: Date;
  end: Date;
}
/** Where new events of a service go, and every calendar of it that takes events. */
export interface Target {
  id: string;
  all: string[];
}
export interface PhoneCalendar {
  /** Services this kind of phone can have a calendar of. */
  possible: GoesService[];
  permission(): Promise<Permission>;
  request(): Promise<Permission>;
  targets(): Promise<Partial<Record<GoesService, Target>>>;
  list(calendars: string[], from: Date, to: Date): Promise<CalendarEntry[]>;
  /** Nothing when the person removed it. */
  get(ref: string): Promise<CalendarEntry | undefined>;
  create(calendar: string, entry: CalendarEntry): Promise<string>;
  update(ref: string, entry: CalendarEntry): Promise<void>;
  remove(ref: string): Promise<void>;
  openSettings(): Promise<void>;
}

export interface CopiesView {
  permission: Permission;
  possible: GoesService[];
  /** Services this phone has a calendar to write to. */
  writes: GoesService[];
  /** `service:event` of copies the person changed in their calendar. */
  changed: string[];
}

interface Made {
  ref: string;
  was: string;
  /** It was there already, so it is not ours to change. */
  foreign?: true;
  changed?: true;
}
interface Kept {
  device: string;
  copies: Record<string, Made>;
}
const key = 'calendar';
const two = (value: number) => String(value).padStart(2, '0');
const clock = (date: Date) => `${two(date.getHours())}:${two(date.getMinutes())}`;
const signed = ({ title, start, end }: CalendarEntry) =>
  copySignature({ title, date: dayKey(start), start: clock(start), end: clock(end) });
const entryOf = (event: { title: string; date: string; start: string; end: string }) => ({
  title: event.title,
  start: new Date(`${event.date}T${event.start}:00`),
  end: new Date(`${event.date}T${event.end}:00`),
});

export function createCopies(
  calendar: PhoneCalendar,
  storage: Storage,
  store: PhoneStore,
  now = () => new Date(),
) {
  let view: CopiesView = {
    permission: 'undetermined',
    possible: calendar.possible,
    writes: [],
    changed: [],
  };
  const listeners = new Set<() => void>();
  const publish = (next: CopiesView) => {
    if (JSON.stringify(next) === JSON.stringify(view)) return;
    view = next;
    for (const listener of listeners) listener();
  };
  /** Events saved here. This phone writes them at once, any other one leaves that a moment. */
  const made = new Set<string>();
  let running: Promise<void> | undefined;
  let again = false;
  let later: ReturnType<typeof setTimeout> | undefined;

  async function load(): Promise<Kept> {
    const saved = await storage.read(key);
    if (saved) return JSON.parse(saved) as Kept;
    const kept = { device: newId(), copies: {} };
    await storage.write({ [key]: JSON.stringify(kept) });
    return kept;
  }

  async function round(): Promise<void> {
    const permission = await calendar.permission();
    if (permission !== 'granted') return publish({ ...view, permission, writes: [], changed: [] });
    const targets = await calendar.targets();
    const kept = await load();
    const save = () => storage.write({ [key]: JSON.stringify(kept) });
    let wait = 0;
    const one = async (goes: EventGoes, service: GoesService) => {
      const id = `${service}:${goes.id}`;
      const mine = kept.copies[id];
      const event = store.view.workspace.events.find((entry) => entry.id === goes.id);
      const wanted = !!event && goes[service] !== false;
      if (mine) {
        if (mine.foreign) {
          if (!wanted) delete kept.copies[id];
        } else {
          const found = await calendar.get(mine.ref);
          if (!wanted) {
            if (found) await calendar.remove(mine.ref);
            delete kept.copies[id];
            await store.update((state) => noteCopy(state, goes.id, service, null));
          } else if (!found) {
            // Removed by the person. The entry stays, so that it is not made again.
          } else if (copySignature(event) === mine.was) delete mine.changed;
          else if (signed(found) === copySignature(event)) mine.was = copySignature(event);
          else if (signed(found) !== mine.was) mine.changed = true;
          else {
            await calendar.update(mine.ref, entryOf(event));
            mine.was = copySignature(event);
            delete mine.changed;
          }
        }
        return save();
      }
      const target = targets[service];
      if (!event || !target || goes[service] !== true || goes[`${service}Copy`]) return;
      if (event.date < dayKey(now())) return;
      const due = Date.parse(goes.at) + writerGrace - now().getTime();
      if (!made.has(goes.id) && due > 0) {
        wait = wait ? Math.min(wait, due) : due;
        return;
      }
      const entry = entryOf(event);
      const day = new Date(`${event.date}T00:00:00`);
      const there = await calendar.list(target.all, day, new Date(day.getTime() + 86_400_000));
      const was = copySignature(event);
      kept.copies[id] = there.some((other) => signed(other) === was)
        ? { ref: '', was, foreign: true }
        : { ref: await calendar.create(target.id, entry), was };
      await save();
    };
    let failure: unknown;
    for (const goes of store.view.workspace.goes ?? [])
      for (const service of goesServices)
        await one(goes, service).catch((error: unknown) => (failure = error));
    // Said again each time, so that a note lost on the way is made good.
    for (const [id, copy] of Object.entries(kept.copies)) {
      const [service, event] = [
        id.slice(0, id.indexOf(':')) as GoesService,
        id.slice(id.indexOf(':') + 1),
      ];
      if (copy.foreign || !goesOf(store.view.workspace, event)) continue;
      await store.update((state) =>
        noteCopy(state, event, service, { by: kept.device, was: copy.was }),
      );
    }
    publish({
      permission,
      possible: calendar.possible,
      writes: goesServices.filter((service) => targets[service]),
      changed: Object.entries(kept.copies).flatMap(([id, copy]) => (copy.changed ? [id] : [])),
    });
    clearTimeout(later);
    if (wait) later = setTimeout(() => void run().catch(() => {}), wait);
    if (failure) throw failure;
  }

  /** One round at a time, and a call during one adds one more. */
  function run(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    running = (async () => {
      do {
        again = false;
        await round();
      } while (again);
    })().finally(() => (running = undefined));
    return running;
  }

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    snapshot: () => view,
    run,
    made: (id: string) => void made.add(id),
    /** Asks the system. Called only when the person turns a calendar on. */
    async allow(): Promise<Permission> {
      const permission = await calendar.request();
      publish({ ...view, permission });
      await run().catch(() => {});
      return permission;
    },
    openSettings: () => calendar.openSettings(),
    stop: () => clearTimeout(later),
  };
}
export type Copies = ReturnType<typeof createCopies>;

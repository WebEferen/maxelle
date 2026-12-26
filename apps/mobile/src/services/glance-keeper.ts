import type { Glance } from './services';
import {
  applyTicks,
  blankToday,
  followable,
  followAheadMs,
  jobOf,
  stampsOf,
  todayTimeline,
  type Followed,
  type NextProps,
  type TodayEntry,
  type WorkProps,
} from '../logic/glance';
import type { PhoneStore, Storage } from '../logic/store';

const key = 'glance';
const codeKey = 'widgetCode';
/** A computer that answers sooner than this needs nothing on the lock screen. */
export const longJobMs = 30_000;
const beatMs = 60_000;
/** How long the lock screen is trusted: while the app is seen, and once it is put away. */
const freshMs = 3 * beatMs;
const putAwayMs = beatMs;
const doneStaysMs = 3 * 60_000;
/** Time for the sync to bring work that a push told of. */
const unknownMs = 60_000;
const startedStaysMs = 5 * 60_000;
/** As long as a computer's push keeps an activity fresh. */
const pushedFreshMs = 10 * 60_000;

/** What the service was told of an activity. */
interface Told {
  token?: string;
  name?: string;
}
interface Kept {
  stamps: Record<string, string>;
  work?: ({ id: string; roomId: string; since: number; props: WorkProps } & Told) | undefined;
  next?: (Followed & { activity: string; since: number; start: number } & Told) | undefined;
  /** The token the service may start activities with, and the day it was told. */
  starts?: string | undefined;
  /** Names the service still has to forget. */
  gone?: string[] | undefined;
  /** Activities that show work this phone cannot find going, and since when. */
  unsure?: Record<string, number> | undefined;
}

export interface KeeperOptions {
  glance: Glance;
  store: PhoneStore;
  storage: Storage;
  hideTitles(): boolean;
  followWork(): boolean;
  visible(): boolean;
  random(size: number): Uint8Array;
  /** The name under which this phone does work itself. */
  phoneId(): string;
  /** The service that pushes Live Activities. It may not be set up, and then nothing changes. */
  remote?: {
    name(ref: string): Promise<string | undefined>;
    send(step: Record<string, unknown>): Promise<{ activity?: string | null } | undefined>;
  };
  now?: () => Date;
}

/** Keeps the widgets and Live Activities saying what the encrypted store says. */
export function createGlanceKeeper(options: KeeperOptions) {
  const { glance, store, storage, now = () => new Date() } = options;
  let queue: Promise<void> = Promise.resolve();
  let kept: Kept | undefined;
  let art: string | undefined;
  let shown = '';
  let pushed = '';
  let pushedAt = 0;
  let pushedNext = '';
  let quiet = false;
  let closedUntil = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Conversations the person wrote in on this phone, newest last. */
  const sent: string[] = [];
  let followed: Followed | undefined;
  const listeners = new Set<() => void>();

  const forget = (roomId: string) => {
    const at = sent.indexOf(roomId);
    if (at >= 0) sent.splice(at, 1);
  };
  const announce = () => {
    const next = kept?.next ? { kind: kept.next.kind, id: kept.next.id } : undefined;
    if (next?.id === followed?.id && next?.kind === followed?.kind) return;
    followed = next;
    for (const listener of listeners) listener();
  };
  const save = () => storage.write({ [key]: JSON.stringify(kept) });
  const newCode = async () => {
    const code = Array.from(options.random(16), (byte) => byte.toString(16).padStart(2, '0')).join(
      '',
    );
    await storage.write({ [codeKey]: code });
    return code;
  };

  /** Without the service, a network or a sync code the widgets go on as before. */
  async function tell(step: Record<string, unknown>) {
    if (now().getTime() < closedUntil) return undefined;
    try {
      return await options.remote?.send(step);
    } catch (error) {
      if ((error as { status?: number }).status === 503) closedUntil = now().getTime() + 3_600_000;
      return undefined;
    }
  }
  const letGo = (state: Kept, gone: Told | undefined) => {
    if (gone?.name) state.gone = [...(state.gone ?? []), gone.name];
  };

  async function load(): Promise<Kept> {
    if (!kept) {
      const saved = await storage.read(key);
      kept = saved ? (JSON.parse(saved) as Kept) : { stamps: {} };
      // What nothing remembers cannot be kept right any more, apart from work the service
      // started, which is taken over below.
      const started = glance.push && options.remote ? glance.activities.ids('work') : [];
      for (const id of glance.activities.ids())
        if (id !== kept.work?.id && id !== kept.next?.activity && !started.includes(id))
          await glance.activities.end(id);
      pushedNext = '';
    }
    return kept;
  }

  const timelineNow = (folder: string) =>
    todayTimeline(store.view.workspace, now(), {
      hidden: options.hideTitles(),
      art: folder,
      canTick: glance.canTick,
    });
  const markOf = (entries: readonly TodayEntry[]) =>
    JSON.stringify(entries.map(({ date, props }, index) => [index && date.getTime(), props]));

  /** What was ticked in the widget is taken before anything is written over it. */
  async function widgets(state: Kept, folder: string, look: boolean): Promise<void> {
    let entries = timelineNow(folder);
    if (!look && markOf(entries) === shown) return;
    const ticked = await glance.ticked();
    if (ticked.length) {
      await store.update((workspace) => applyTicks(workspace, ticked, state.stamps));
      entries = timelineNow(folder);
    }
    const mark = markOf(entries);
    if (!ticked.length && mark === shown) return;
    state.stamps = stampsOf(store.view.workspace, entries);
    await save();
    glance.show(entries, (await storage.read(codeKey)) || (await newCode()));
    shown = mark;
  }

  async function work(state: Kept, folder: string): Promise<void> {
    const time = now().getTime();
    const hidden = options.hideTitles();
    let current = state.work;
    if (current) {
      const job = jobOf(store.view.workspace, current.roomId, now(), hidden);
      if (!options.followWork() || job.state === 'gone' || job.state === 'paused') {
        await glance.activities.end(current.id);
        current = undefined;
      } else if (job.state === 'over') {
        const { props } = current;
        await glance.activities.end(
          current.id,
          { ...props, phase: 'done', doing: '', done: props.total },
          new Date(time + doneStaysMs),
        );
        forget(current.roomId);
        current = undefined;
      } else {
        const props: WorkProps = { ...job.props, since: current.since, art: folder };
        const mark = JSON.stringify(props);
        if (mark !== pushed || (options.visible() && time - pushedAt >= beatMs)) {
          const until = new Date(time + (options.visible() ? freshMs : putAwayMs));
          // False when the person swiped it away. It does not come back for the same job.
          if (await glance.activities.update(current.id, props, until)) {
            current = { ...current, props };
            pushed = mark;
            pushedAt = time;
          } else {
            forget(current.roomId);
            current = undefined;
          }
        }
      }
      if (current !== state.work) {
        if (!current) letGo(state, state.work);
        state.work = current;
        await save();
      }
    }
    if (current || !options.followWork() || !options.visible() || !glance.live) return;
    for (const roomId of [...sent].reverse()) {
      const job = jobOf(store.view.workspace, roomId, now(), hidden);
      if (job.state !== 'going') {
        forget(roomId);
        continue;
      }
      if (job.askedAt !== undefined && time - job.askedAt < longJobMs) continue;
      const props: WorkProps = { ...job.props, since: time, art: folder };
      const id = glance.activities.start(
        'work',
        props,
        'maxelle:///chat/' + encodeURIComponent(roomId),
        new Date(time + freshMs),
      );
      if (!id) return;
      state.work = { id, roomId, since: time, props };
      pushed = JSON.stringify(props);
      pushedAt = time;
      await save();
      return;
    }
  }

  const nextProps = (
    found: NonNullable<ReturnType<typeof followable>>,
    since: number,
    folder: string,
  ): NextProps => ({ ...found, since, art: folder });

  async function next(state: Kept, folder: string): Promise<void> {
    const current = state.next;
    if (!current) return;
    const found = followable(store.view.workspace, current, options.hideTitles());
    const over =
      !found || found.start !== current.start || now().getTime() > found.start + startedStaysMs;
    if (!over) {
      const props = nextProps(found, current.since, folder);
      const mark = JSON.stringify(props);
      if (mark === pushedNext) return;
      if (await glance.activities.update(current.activity, props, new Date(found.start))) {
        pushedNext = mark;
        return;
      }
    } else await glance.activities.end(current.activity);
    letGo(state, current);
    state.next = undefined;
    await save();
  }

  /** Work the service put on the lock screen while the app was closed. */
  async function adopt(state: Kept, folder: string, synced: boolean): Promise<void> {
    const { push } = glance;
    if (!push || !options.remote) return;
    const unsure = state.unsure ?? {};
    const still: Record<string, number> = {};
    delete state.unsure;
    for (const id of glance.activities.ids('work')) {
      if (id === state.work?.id) continue;
      const token = await push.token(id);
      // The service knows which work it started on this phone.
      const answer = token && (await tell({ step: 'token', token, sandbox: push.sandbox }));
      if (!answer) {
        if (unsure[id]) still[id] = unsure[id];
        continue;
      }
      const name = answer.activity;
      let roomId: string | undefined;
      for (const room of store.view.workspace.rooms)
        if (name && (await options.remote.name('work:' + room.id)) === name) roomId = room.id;
      if (!name || !options.followWork() || (state.work && state.work.roomId === roomId)) {
        await glance.activities.end(id);
        // Its token took the place of ours, so ours is told again.
        if (state.work) delete state.work.token;
        continue;
      }
      const job = roomId && jobOf(store.view.workspace, roomId, now(), options.hideTitles());
      const since = now().getTime();
      if (!roomId || !job || job.state !== 'going') {
        const first = unsure[id] ?? since;
        const room = store.view.workspace.rooms.find((entry) => entry.id === roomId);
        // A computer that answers its own question says so nowhere else.
        const answering = room?.messages.at(-1)?.role === 'user';
        const patience = answering ? pushedFreshMs : synced ? 0 : unknownMs;
        if (since - first >= patience) {
          await glance.activities.end(id);
          letGo(state, { name });
        } else still[id] = first;
        continue;
      }
      if (state.work) continue;
      state.work = { id, roomId, since, token, name, props: { ...job.props, since, art: folder } };
      pushed = '';
      await save();
    }
    if (Object.keys(still).length) state.unsure = still;
  }

  /** Keeps the service's list of where to push the same as what is on this phone. */
  async function live(state: Kept): Promise<void> {
    const { push } = glance;
    if (!push || !options.remote) return;
    const before = JSON.stringify(state);
    const start = options.followWork() ? push.startToken() : undefined;
    // Told again every day, as the service drops what is old.
    const starts = start && start + ':' + Math.floor(now().getTime() / 86_400_000);
    if (start && starts !== state.starts) {
      if (await tell({ step: 'start-token', token: start, sandbox: push.sandbox }))
        state.starts = starts;
    } else if (!options.followWork() && state.starts) {
      if (await tell({ step: 'forget', start: true })) delete state.starts;
    }
    const { work, next } = state;
    for (const [entry, id, ref] of [
      [work, work?.id, 'work:' + work?.roomId],
      [next, next?.activity, 'next:' + next?.kind + ':' + next?.id],
    ] as const) {
      if (!entry || !id) continue;
      const token = await push.token(id);
      if (!token || token === entry.token) continue;
      const name = await options.remote.name(ref);
      if (name && (await tell({ step: 'token', activity: name, token, sandbox: push.sandbox })))
        Object.assign(entry, { token, name });
    }
    for (const name of state.gone ?? [])
      if (await tell({ step: 'forget', activity: name }))
        state.gone = state.gone!.filter((other) => other !== name);
    if (JSON.stringify(state) !== before) await save();
  }

  /** Comes back when a short question has become a long one, and to keep the work fresh. */
  function schedule(state: Kept): void {
    clearTimeout(timer);
    timer = undefined;
    if (quiet || !glance.live || !options.visible()) return;
    if (state.work || state.unsure || (sent.length && options.followWork()))
      timer = setTimeout(() => void refresh(), state.work ? beatMs : longJobMs);
  }

  function enqueue(action: () => Promise<void>): Promise<void> {
    queue = queue.then(action).catch(() => {});
    return queue;
  }

  /**
   * `look` also reads what was ticked when nothing here changed. `synced` says the store was
   * brought up to date just now, so work it does not know going is over.
   */
  function refresh(look = false, synced = false): Promise<void> {
    return enqueue(async () => {
      if (!glance.available || store.view.status !== 'ready' || quiet) return;
      const state = await load();
      art ??= await glance.art();
      await widgets(state, art, look);
      await adopt(state, art, synced);
      await work(state, art);
      await next(state, art);
      await live(state);
      schedule(state);
      announce();
    });
  }

  glance.push?.listen(() => void refresh());

  return {
    refresh,
    /** The work the service put on the lock screen has ended. Needs no key, so also while locked. */
    over(): Promise<void> {
      return enqueue(async () => {
        if (!glance.available || quiet) return;
        const state = await load();
        for (const id of glance.activities.ids('work'))
          if (id !== state.work?.id) await glance.activities.end(id);
        delete state.unsure;
      });
    },
    /** Whether a link came from our widget. Read from storage, so it works as the app opens. */
    async allows(code: string | undefined): Promise<boolean> {
      return !!code && code === (await storage.read(codeKey));
    },
    /** The person asked for something here. A long job that follows may show on the lock screen. */
    sent(roomId: string): void {
      forget(roomId);
      sent.push(roomId);
      void refresh();
    },
    /** The app leaves the screen and will not know what happens next. */
    hidden(): Promise<void> {
      clearTimeout(timer);
      return enqueue(async () => {
        const current = kept?.work;
        if (!current || quiet) return;
        const room = store.view.workspace.rooms.find(({ id }) => id === current.roomId);
        const team = room?.team?.state === 'working' ? room.team : undefined;
        const elsewhere = team
          ? team.by !== options.phoneId()
          : !!room?.messages.findLast(({ role }) => role === 'user')?.ask;
        await glance.activities.update(
          current.id,
          current.props,
          // A computer that pushes to this activity keeps it fresh.
          new Date(now().getTime() + (current.token && elsewhere ? pushedFreshMs : putAwayMs)),
        );
      });
    },
    follow(entry: Followed): Promise<void> {
      const result = queue.then(async () => {
        const state = await load();
        art ??= await glance.art();
        const found = followable(store.view.workspace, entry, options.hideTitles());
        const time = now().getTime();
        if (!found || found.start <= time) throw new Error('This has no time ahead to count to.');
        if (found.start - time > followAheadMs)
          throw new Error('The lock screen can follow it from 8 hours before it starts.');
        if (state.next) {
          await glance.activities.end(state.next.activity);
          letGo(state, state.next);
          state.next = undefined;
        }
        const props = nextProps(found, time, art);
        const id = glance.activities.start('next', props, found.url, new Date(found.start));
        if (!id)
          throw new Error('Allow Live Activities for Maxelle in the settings of your phone.');
        state.next = { ...entry, activity: id, since: time, start: found.start };
        pushedNext = JSON.stringify(props);
        await save();
        announce();
        await live(state);
      });
      queue = result.catch(() => {});
      return result;
    },
    unfollow(): Promise<void> {
      return enqueue(async () => {
        const state = await load();
        if (!state.next) return;
        await glance.activities.end(state.next.activity);
        letGo(state, state.next);
        state.next = undefined;
        await save();
        announce();
        await live(state);
      });
    },
    following: {
      snapshot: () => followed,
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
    },
    /** Has the service forget this phone, while the sign-in still works. */
    leaving(): Promise<void> {
      return enqueue(async () => {
        if (!glance.push || !options.remote) return;
        await tell({ step: 'forget' });
        // Nothing is told again while the sign-out goes on.
        closedUntil = now().getTime() + 60_000;
        if (!kept) return;
        delete kept.starts;
        delete kept.gone;
      });
    },
    /** Takes everything off the home and lock screen, until the app is opened again. */
    signedOut(): Promise<void> {
      quiet = true;
      clearTimeout(timer);
      return enqueue(async () => {
        if (!glance.available) return;
        for (const id of glance.activities.ids()) await glance.activities.end(id);
        art ??= await glance.art();
        glance.show(blankToday(now(), art), await newCode());
        kept = { stamps: {} };
        shown = '';
        sent.length = 0;
        await storage.write({ [key]: null });
        announce();
      });
    },
    signedIn(): void {
      if (!quiet) return;
      quiet = false;
      void refresh();
    },
  };
}

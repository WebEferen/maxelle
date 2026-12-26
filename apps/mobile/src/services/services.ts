import {
  addDecision,
  approvalKey,
  type LiveRequest,
  cloudViewKey,
  makeLiveRequest,
  askComputer,
  cloudCan,
  askTeamStop,
  endTeam,
  interruptTeams,
  teamOpen,
  assistantOf,
  droppedFiles,
  endAsk,
  makeDecision,
  createWorkspace,
  setSettings,
  withdrawDecision,
  type ApprovalKey,
  type Device,
  type MessageFile,
  type Workspace,
  addMessage,
  linkDocument,
  createRoom,
  inviteAgents,
  newId,
} from '@maxelle/core';
import { forComputer } from '../logic/named';
import { arrived, type Note } from '../logic/notes';
import { openChannel, type Channel } from '../../../../packages/sync/channel';
import { emailSignIn } from '../../../../packages/sync/cloud';
import { CloudSync, type CloudView } from '../../../desktop/ui/cloud-sync';
import { documentPasses } from '../logic/document-pass';
import { createDocuments } from '../logic/documents';
import type { FileStore, Picked } from '../logic/attachments';
import type { Speech } from '../logic/dictation';
import { Fetcher } from '../logic/fetcher';
import type { NextProps, TodayEntry, WorkProps } from '../logic/glance';
import { createGlanceKeeper } from './glance-keeper';
import { noComputers, watchComputers, type Computers } from '../logic/presence';
import { createAccount, type Account, type AccountOptions } from '../logic/account';
import { finishIntro, needsIntro, type Works } from '../logic/onboarding';
import { isProvider, planQuota, providers, type Options, type ProviderId } from '../logic/provider';
import { createCopies, type PhoneCalendar } from '../logic/copies';
import { alarms, type Alarm } from '../logic/reminders';
import { permissionList, type Access } from '../logic/permissions';
import { createNearby } from '../logic/nearby';
import { createPlaces, type PlacesPlatform } from '../logic/places';
import { Replier } from '../logic/replier';
import { PhoneStore, type Storage } from '../logic/store';

export interface Notifier {
  /** False where the system cannot show them. */
  available: boolean;
  /** Asks for permission when needed. */
  allow(): Promise<boolean>;
  replace(alarms: Alarm[], hideTitles: boolean): Promise<void>;
  show(note: Note): Promise<void>;
  /** Where a push reaches this phone. Nothing where that does not work, as in Expo Go. */
  /** `quiet`: also where notifications are not allowed, for pushes that show nothing. */
  pushToken(quiet?: boolean): Promise<string | undefined>;
  /** Stops pushes. The reminders the phone planned itself stay. */
  stopPushes(): Promise<void>;
  /** The system gave the phone another address. */
  onPushToken(listener: (token: string) => void): void;
}

/** Widgets and Live Activities of the phone. */
export interface Glance {
  /** False where there are no widgets. */
  available: boolean;
  /** False where there are no Live Activities. */
  live: boolean;
  /** Whether a task can be ticked off in the widget and read back. */
  canTick: boolean;
  /** Puts the pictures where widgets can read them and gives that folder. */
  art(): Promise<string>;
  /** Tasks ticked off in the widget since it was last written. */
  ticked(): Promise<string[]>;
  /** `code` goes into the links of the Ask widget. */
  show(entries: TodayEntry[], code: string): void;
  activities: {
    /** Gives the id, or nothing where the system refuses. */
    start(
      kind: 'work' | 'next',
      props: WorkProps | NextProps,
      url: string,
      staleAt: Date,
    ): string | undefined;
    /** False when it is gone. */
    update(id: string, props: WorkProps | NextProps, staleAt: Date): Promise<boolean>;
    /** Without a time it leaves the lock screen at once. */
    end(id: string, props?: WorkProps, until?: Date): Promise<void>;
    ids(kind?: 'work' | 'next'): string[];
  };
  /** Where the service can push to. Missing without Live Activities. */
  push?: {
    /** Whether the tokens belong to Apple's sandbox. */
    sandbox: boolean;
    token(id: string): Promise<string | undefined>;
    /** The token that lets the service start an activity, once the system gave it. */
    startToken(): string | undefined;
    /** Told when the system gives or changes a token. */
    listen(changed: () => void): void;
  };
}

export interface Platform {
  /** Connects the channel that tells whether a computer is on. Nothing means it is never known. */
  socket?: (url: string) => WebSocket;
  storage: Storage;
  /** Whether what is stored is encrypted by the app itself. */
  encrypted(): boolean;
  secrets: AccountOptions['secrets'];
  notifier: Notifier;
  places: PlacesPlatform;
  /** What the system allows now. Reading it asks nothing. */
  access: { notifications(): Promise<Access>; microphone(): Promise<Access> };
  glance: Glance;
  authorize: AccountOptions['authorize'];
  random: AccountOptions['random'];
  fetch: Options['fetch'];
  files: FileStore;
  speech: Speech;
  /** The calendars of the phone, where it has any. */
  calendar?: PhoneCalendar | undefined;
  syncAvailable: boolean;
  redirectUri: string;
  /** Set by tests only. The switch lives in packages/sync/cloud.ts. */
  emailSignIn?: boolean;
  visible(): boolean;
  /** Says when the app is put away and when it is back. */
  onVisible?(listener: (visible: boolean) => void): void;
}

export interface PhoneState {
  /** Providers with a saved key. */
  keys: ProviderId[];
  hideTitles: boolean;
  /** The person closed the list of first steps on Home. */
  stepsDismissed: boolean;
  /** Where the person wants the agents to work, chosen in the introduction. */
  works: Works;
  /** Computers that let this phone approve. */
  approvers: Device[];
  notifyAnswers: boolean;
  notifyWaiting: boolean;
  /** Show long work on the lock screen. */
  followWork: boolean;
}

const keyName = (provider: ProviderId) => 'key.' + provider;
const prefsKey = 'prefs';
const approveKey = 'approve';
const seenKey = 'computers.seen';
/** How long a computer that is on has to take a question before the cloud is woken. */
const cloudLater = 20_000;
/** The same rule as on the desktop, or a key saved here would be refused there. */
const validKey = /^[\x21-\x7e]{12,400}$/;

/** Everything the screens work with. The platform parts are handed in, so tests can fake them. */
export function createServices(platform: Platform) {
  const store = new PhoneStore(platform.storage);
  const copies = platform.calendar && createCopies(platform.calendar, platform.storage, store);
  const addCopies = () => void copies?.run().catch(() => {});
  const key = (provider: ProviderId) => platform.secrets.get(keyName(provider));
  const account: Account = createAccount({
    redirectUri: platform.redirectUri,
    secrets: platform.secrets,
    storage: platform.storage,
    authorize: platform.authorize,
    random: platform.random,
    request: platform.fetch,
    emailSignIn: platform.emailSignIn,
  });
  const phoneId = () => sync.view.device?.id ?? 'phone';
  let putAway = 0;
  const back: (() => void)[] = [];
  platform.onVisible?.((visible) => {
    if (!visible) {
      putAway = Date.now();
      void glance.hidden();
    } else {
      // Woken while the phone was locked, the app could not open its data.
      if (store.view.status === 'error') void start();
      addCopies();
      for (const go of back.splice(0)) go();
      void glance.refresh(true);
    }
    follow();
    // A timer does not run in an app that is put away, so what waits is not left to it.
    if (!visible && waking) void wakeUntaken();
  });
  /** The system cuts connections of an app that is put away. */
  async function cameBack(since: number): Promise<boolean> {
    if (putAway < since) return false;
    if (!platform.visible()) await new Promise<void>((resolve) => back.push(resolve));
    return true;
  }
  const replier = new Replier({
    store,
    key,
    plan: account.models,
    planReady: () => !!view.billing?.models,
    handOver: toComputer,
    device: phoneId,
    cameBack,
    fetch: platform.fetch,
    files: platform.files,
  });

  const fetcher = new Fetcher({
    store,
    storage: platform.storage,
    files: platform.files,
    take: (id, parts) => account.takeFile(id, parts),
    sync: () => void sync.run(false),
  });

  const listeners = <T>(read: () => T) => {
    const all = new Set<() => void>();
    return {
      snapshot: read,
      subscribe: (listener: () => void) => {
        all.add(listener);
        return () => void all.delete(listener);
      },
      emit: () => {
        for (const listener of all) listener();
      },
    };
  };

  let state: PhoneState = {
    keys: [],
    hideTitles: false,
    stepsDismissed: false,
    works: 'computer',
    approvers: [],
    notifyAnswers: false,
    notifyWaiting: false,
    followWork: true,
  };
  const glance = createGlanceKeeper({
    glance: platform.glance,
    store,
    storage: platform.storage,
    hideTitles: () => state.hideTitles,
    followWork: () => state.followWork,
    visible: platform.visible,
    random: platform.random,
    phoneId,
    remote: {
      name: (ref) => account.activityName(ref),
      send: (step) => account.activity(step),
    },
  });
  const savePrefs = (patch: Partial<PhoneState>) => {
    const { hideTitles, stepsDismissed, works, notifyAnswers, notifyWaiting, followWork } = {
      ...state,
      ...patch,
    };
    return platform.storage.write({
      [prefsKey]: JSON.stringify({
        hideTitles,
        stepsDismissed,
        works,
        notifyAnswers,
        notifyWaiting,
        followWork,
      }),
    });
  };
  const phone = listeners(() => state);
  const publish = (patch: Partial<PhoneState>) => {
    state = { ...state, ...patch };
    phone.emit();
  };

  async function approvals(): Promise<ApprovalKey[]> {
    const saved = await platform.secrets.get(approveKey);
    return saved ? (JSON.parse(saved) as ApprovalKey[]) : [];
  }
  async function keepApprovals(keys: ApprovalKey[]): Promise<void> {
    if (keys.length) await platform.secrets.set(approveKey, JSON.stringify(keys));
    else await platform.secrets.delete(approveKey);
    publish({ approvers: keys.map(({ computer }) => computer) });
  }

  /** The keys go with the data. One that was changed here meanwhile stays as it is. */
  async function exchange(workspace: Workspace) {
    const names = Object.keys(providers) as ProviderId[];
    const values: Record<string, string> = {};
    for (const name of names) {
      const value = await key(name);
      if (value) values[name] = value;
    }
    const { apiKeys, sent, ...answer } = await account.sync(workspace, { names, values });
    if (sent) channel?.look();
    let kept = state.keys;
    for (const name of names) {
      const next = apiKeys[name];
      if (next === undefined || ((await key(name)) ?? undefined) !== values[name]) continue;
      if (next === null) await platform.secrets.delete(keyName(name));
      else if (validKey.test(next)) await platform.secrets.set(keyName(name), next);
      else continue;
      kept = kept.filter((entry) => entry !== name).concat(next === null ? [] : name);
    }
    if (kept !== state.keys) publish({ keys: kept });
    return answer;
  }

  /** A key that came from another device is used when the chosen provider has none. */
  async function useSyncedKey(): Promise<void> {
    const { provider } = store.view.workspace.settings;
    if (state.keys[0] && !(state.keys as string[]).includes(provider))
      await services.useProvider(state.keys[0]);
  }

  /** The model of a new workspace that nobody chose, and that no phone can run. */
  const { provider: untouched, model: untouchedModel } = createWorkspace().settings;
  /** Someone with a plan can talk at once. A choice that was made is never replaced. */
  async function startWithPlan(): Promise<void> {
    const { provider, model } = store.view.workspace.settings;
    if (state.keys.length || provider !== untouched || model !== untouchedModel) return;
    await services.usePlan();
  }

  let view: CloudView;
  let cloudState: CloudView['state'] = 'off';
  const cloud = listeners(() => view);
  const sync = new CloudSync({
    status: () => account.status(),
    step: async (step) => {
      // While the sign-in still works.
      if (step === 'leave' || step === 'erase' || step === 'delete') await glance.leaving();
      return account.step(step);
    },
    enter: (code) => account.enter(code),
    email: (address) => account.email(address),
    otp: (code) => account.otp(code),
    sync: exchange,
    keep: async (ticket) => {
      await account.keep(ticket);
      await useSyncedKey();
    },
    current: () => store.view.workspace,
    replace: (before, next) => store.replace(before, next),
    changed: () => {
      view = sync.view;
      cloud.emit();
      follow();
      if (syncsDocuments() !== documentsOn) {
        documentsOn = !documentsOn;
        papers.start();
      }
      if (view.state === cloudState) return;
      // Signed out: what this phone may approve goes with the account.
      if (view.state === 'off' && cloudState === 'on') {
        void keepApprovals([]);
        void glance.signedOut();
        computers.forget();
        void platform.storage.write({ [seenKey]: null });
      } else if (view.state === 'on') glance.signedIn();
      cloudState = view.state;
      void register();
    },
    visible: platform.visible,
    lively: () =>
      platform.visible() &&
      [
        ...asking().map(({ ask }) => ask!),
        ...store.view.workspace.rooms
          .filter(({ team }) => team?.state === 'working')
          .map(({ messages, createdAt }) => ({ at: messages.at(-1)?.createdAt ?? createdAt })),
        ...(store.view.workspace.mindAsks ?? []),
        ...(store.view.workspace.questions ?? []),
        ...(store.view.workspace.fileAsks ?? []).filter(({ state }) => state === 'waiting'),
        ...(store.view.workspace.decisions ?? []).filter(
          ({ state }) => state === 'waiting' || state === 'claimed',
        ),
      ].some(({ at }) => Date.now() - Date.parse(at) < 10 * 60_000),
    synced: () => {},
  });
  view = sync.view;

  const documents = createDocuments(store, platform.files);
  const syncsDocuments = () => sync.view.state === 'on' && sync.view.plan !== 'basic';
  let documentsOn = false;
  /** Documents with writing that is not saved yet, which nothing that arrives may replace. */
  const writing = new Set<string>();
  let watched: () => void = () => {};
  const documentViews = listeners(() => papers.view);
  const papers = documentPasses({
    store,
    storage: platform.storage,
    files: platform.files,
    account,
    on: syncsDocuments,
    visible: platform.visible,
    writing,
    changed: () => watched(),
  });
  watched = documentViews.emit;

  const asking = () =>
    store.view.workspace.rooms
      .flatMap((room) => room.messages)
      .filter(({ ask }) => ask && ask.state !== 'failed');

  /** The computer answers when the person chose so and it can: files never leave this phone. */
  async function answer(roomId: string, agentIds: readonly string[], here = false): Promise<void> {
    glance.sent(roomId);
    // A question that failed or still waits elsewhere is asked once, by whoever answers now.
    const earlier = store.view.workspace.rooms.find(({ id }) => id === roomId)?.messages ?? [];
    for (const { id, ask } of earlier) if (ask) await store.update((next) => endAsk(next, id));
    const last = store.view.workspace.rooms.find(({ id }) => id === roomId)?.messages.at(-1);
    if (view.billing?.models) await startWithPlan();
    // Whoever runs the team has its lead read this.
    const team = store.view.workspace.rooms.find(({ id }) => id === roomId);
    if (team?.team && teamOpen(team)) {
      if (here || team.team.by === phoneId() || sync.view.state !== 'on')
        return replier.goOn(roomId);
      return toComputer(roomId, [team.team.lead]);
    }
    if (here || state.works === 'phone' || last?.files?.length)
      return replier.answer(roomId, agentIds);
    const only = sync.view.state === 'on' && last && forComputer(store.view.workspace, last);
    if (only) return toComputer(roomId, agentIds, only);
    // Nobody waits for a computer to wake up for something this phone can answer.
    if (await replier.canAnswer(agentIds))
      return replier.answer(roomId, agentIds, sync.view.state === 'on');
    if (sync.view.state !== 'on') {
      if (state.keys.length || view.billing?.models) return replier.answer(roomId, agentIds);
      return replier.fail(
        roomId,
        agentIds,
        'Your message is saved. Turn on syncing in Settings, so your computer can answer, or add a key to answer on this phone.',
      );
    }
    await toComputer(roomId, agentIds);
  }
  async function stopTeam(roomId: string): Promise<void> {
    if (replier.teams.going(roomId)) return replier.stop(roomId);
    await store.update((next) => askTeamStop(next, roomId));
    await sync.run(false);
  }
  async function toComputer(
    roomId: string,
    agentIds: readonly string[],
    only: ReturnType<typeof forComputer> = {},
  ): Promise<void> {
    replier.clear(roomId);
    await store.update((next) => askComputer(next, roomId, agentIds, new Date(), '', only));
    await sync.run(false);
    if (!only.computer) wake(agentIds);
  }
  let waking: ReturnType<typeof setTimeout> | undefined;
  /** The computer goes first. The cloud takes it when nobody else does. */
  function wake(agentIds: readonly string[]): void {
    if (!sync.view.work?.on || !cloudCan(store.view.workspace, agentIds)) return;
    if (seats.snapshot().all !== 'on') return void account.wake().catch(() => {});
    // Waking the cloud costs hours, and the computer that is on will likely take it.
    clearTimeout(waking);
    waking = setTimeout(() => void sync.run(false).then(wakeUntaken), cloudLater);
  }
  async function wakeUntaken(): Promise<void> {
    if (!waking) return;
    clearTimeout(waking);
    waking = undefined;
    if (asking().some(({ ask }) => ask!.state === 'waiting' && !ask!.computer))
      await account.wake().catch(() => {});
  }

  const computers = watchComputers();
  let shown: Computers = noComputers;
  const seats = listeners(() => shown);
  let recount: ReturnType<typeof setTimeout> | undefined;
  function count(): void {
    clearTimeout(recount);
    const next = computers.read(store.view.workspace);
    if (JSON.stringify(next) !== JSON.stringify(shown)) {
      shown = next;
      seats.emit();
    }
    const wait = computers.next(store.view.workspace);
    if (wait) recount = setTimeout(count, wait);
  }
  const nonce = () =>
    Array.from(platform.random(16), (byte) => byte.toString(16).padStart(2, '0')).join('');
  let channel: Channel | undefined;
  /** Views of a computer that are open on this phone. */
  const viewers = new Set<(parcel: unknown) => void>();
  /** Connected only while the app is open in front. */
  function follow(): void {
    const wanted = !!platform.socket && platform.visible() && sync.view.state === 'on';
    if (wanted === !!channel) return;
    if (!wanted) {
      channel!.close();
      channel = undefined;
      computers.peers(undefined);
      return count();
    }
    const here = { device: '', kind: 'phone' as const };
    channel = openChannel({
      here,
      async session() {
        here.device ||= await account.deviceId();
        return account.channelSession();
      },
      socket: platform.socket!,
      peers: (peers) => {
        computers.peers(peers);
        void platform.storage.write({ [seenKey]: JSON.stringify(computers.kept()) });
        count();
      },
      look: () => sync.nudge(),
      live: (parcel) => viewers.forEach((viewer) => viewer(parcel)),
    });
  }

  const places = createPlaces(platform.places, store, () => state.hideTitles);
  const permissions = permissionList({
    system: platform.places.system,
    notifications: platform.notifier.available
      ? {
          access: () => platform.access.notifications(),
          on: () => store.view.workspace.settings.notifications,
          async turnOn() {
            await services.setReminders(true);
            await services.setNotify({ notifyWaiting: true });
          },
        }
      : undefined,
    location: {
      access: () => platform.places.permission(),
      async ask() {
        const granted = await platform.places.ask();
        void places.replan();
        return granted;
      },
    },
    calendar: copies && {
      access: async () => {
        const state = await platform.calendar!.permission();
        return state === 'granted' ? 'on' : state === 'denied' ? 'off' : 'ask';
      },
      ask: async () => (await copies.allow()) === 'granted',
    },
    microphone: platform.speech.available
      ? {
          access: () => platform.access.microphone(),
          ask: async () =>
            !(await platform.speech.allow(store.view.workspace.settings.dictation ?? '')),
        }
      : undefined,
  });

  let planned = '';
  let planning: Promise<void> = Promise.resolve();
  function remind(): Promise<void> {
    void places.replan();
    planning = planning
      .then(async () => {
        if (store.view.status !== 'ready' || !platform.notifier.available) return;
        const next = alarms(store.view.workspace, new Date(), state.hideTitles);
        const mark = JSON.stringify([next, state.hideTitles]);
        if (mark === planned) return;
        await platform.notifier.replace(next, state.hideTitles);
        planned = mark;
      })
      .catch(() => {});
    void planning.then(register);
    return planning;
  }

  let viewing = '';
  let pushTo: string | undefined;
  let registering: Promise<void> = Promise.resolve();
  function register(): Promise<void> {
    registering = registering
      .then(async () => {
        if (store.view.status !== 'ready') return;
        const { workspace } = store.view;
        const kinds = [
          ...(state.notifyAnswers ? (['answer'] as const) : []),
          ...(state.notifyWaiting ? (['waiting'] as const) : []),
        ];
        // What is on the home and lock screen stays right while the app is closed.
        const quiet = platform.glance.available;
        const wanted =
          (workspace.settings.notifications || kinds.length > 0 || quiet) &&
          (await account.status()).state === 'on';
        if (!wanted) {
          if ((await platform.storage.read('pushing')) === null) return;
          await platform.notifier.stopPushes();
          await account.unregister();
          await platform.storage.write({ pushing: null });
          pushTo = undefined;
          return;
        }
        pushTo ??= await platform.notifier.pushToken(quiet);
        if (!pushTo) return;
        await platform.storage.write({ pushing: '1' });
        await account.register(
          pushTo,
          alarms(workspace, new Date(), state.hideTitles).map(({ id }) => id),
          { reminders: workspace.settings.notifications, kinds, ...(quiet ? { quiet } : {}) },
        );
      })
      .catch(() => {});
    return registering;
  }

  let starting: Promise<void> | undefined;
  /** Runs once. It can be tried again only when the data could not be opened. */
  function start(): Promise<void> {
    return (starting ??= begin().finally(() => {
      if (store.view.status !== 'ready') starting = undefined;
    }));
  }

  let woken = 0;
  /**
   * A push woke the app: brings the news in and shows it on the home and lock screen. While the
   * phone is locked its keys cannot be read, and then only finished work is taken off.
   */
  async function wokenUp(over: boolean): Promise<boolean> {
    woken++;
    try {
      if (over) await glance.over();
      await start();
      if (store.view.status !== 'ready') return over;
      try {
        await account.status();
      } catch {
        return over;
      }
      if (over) await glance.over();
      await sync.start();
      await sync.run(false);
      // A round that was cut off when the app was put away ends with an error.
      if (sync.view.error) await sync.run(false);
      await glance.refresh(true, sync.view.state === 'on' && !sync.view.error);
      return true;
    } finally {
      woken--;
    }
  }

  async function begin(): Promise<void> {
    await store.load();
    if (store.view.status !== 'ready') return;
    const seen = await platform.storage.read(seenKey).catch(() => null);
    computers.remember(seen ? JSON.parse(seen) : {});
    const saved = await platform.storage.read(prefsKey).catch(() => null);
    const keys: ProviderId[] = [];
    for (const provider of Object.keys(providers) as ProviderId[])
      if (await key(provider).catch(() => null)) keys.push(provider);
    const prefs = saved ? JSON.parse(saved) : {};
    publish({
      keys,
      hideTitles: prefs.hideTitles === true,
      stepsDismissed: prefs.stepsDismissed === true,
      works: prefs.works === 'phone' ? 'phone' : 'computer',
      notifyAnswers: prefs.notifyAnswers === true,
      notifyWaiting: prefs.notifyWaiting === true,
      followWork: prefs.followWork !== false,
      approvers: (await approvals().catch(() => [])).map(({ computer }) => computer),
    });
    // Someone who already uses the app never gets the introduction, also after deleting everything.
    const { workspace } = store.view;
    if (!needsIntro(workspace) && !assistantOf(workspace).onboardedAt)
      await store.update(finishIntro);
    // Work this phone left when the app was closed waits for the person.
    await store.update((now) => interruptTeams(now, phoneId()));
    let last = store.view.workspace;
    store.subscribe(() => {
      if (store.view.workspace === last) return;
      const gone = droppedFiles(last, store.view.workspace);
      // The push that woke the app has told of it already.
      if (platform.notifier.available && !(woken && !platform.visible()))
        for (const note of arrived(last, store.view.workspace, {
          answers: state.notifyAnswers,
          waiting: state.notifyWaiting,
          hideTitles: state.hideTitles,
          viewing,
        }))
          void platform.notifier.show(note).catch(() => {});
      const written =
        last.documents !== store.view.workspace.documents ||
        last.documentSync !== store.view.workspace.documentSync;
      last = store.view.workspace;
      count();
      if (gone.length) platform.files.remove(gone);
      if (written) papers.soon();
      fetcher.check();
      sync.soon();
      void remind();
      addCopies();
      void glance.refresh();
    });
    platform.notifier.onPushToken((token) => {
      pushTo = token;
      void register();
    });
    count();
    void remind();
    addCopies();
    void glance.refresh(true);
    void fetcher.load();
    void sync.start();
    void documents.purge().catch(() => {});
  }

  const services = {
    documents: {
      ...documents,
      ...documentViews,
      sync: (asked = false) => papers.run(asked),
      answer: (remove: readonly string[], keep: readonly string[]) => papers.answer(remove, keep),
      download: (ids: readonly string[]) => papers.download(ids),
      writing(id: string, on: boolean): void {
        if (on) writing.add(id);
        else if (writing.delete(id)) papers.soon();
      },
    },
    store,
    calendar: copies,
    replier,
    fetcher,
    answer,
    stopTeam,
    goOnTeam: (roomId: string) => {
      glance.sent(roomId);
      return replier.goOn(roomId);
    },
    glance: {
      available: platform.glance.available,
      live: platform.glance.live,
      allows: glance.allows,
      follow: glance.follow,
      unfollow: glance.unfollow,
      following: glance.following,
    },
    endTeam: (roomId: string) => store.update((next) => endTeam(next, roomId)),
    /** The person does not want to wait for the computer any longer. */
    async withdraw(messageId: string): Promise<void> {
      await store.update((next) => endAsk(next, messageId));
    },
    account,
    computers: seats,
    phone,
    places,
    nearby: createNearby(platform.places),
    permissions,
    /** What the computer showed after the person added this phone there. */
    approvalKeys: approvals,
    /** What a view of a computer of the person needs. */
    watch: {
      pair: async (id: string) => (await approvals()).find(({ computer }) => computer.id === id),
      device: () => account.deviceId(),
      send: (parcel: object) => channel?.live(parcel) ?? false,
      hear(viewer: (parcel: unknown) => void) {
        viewers.add(viewer);
        return () => void viewers.delete(viewer);
      },
      nonce,
    },
    /** Proof for the cloud computer, one for each computer this phone is paired with. */
    async cloudRequests(): Promise<LiveRequest[]> {
      return Promise.all(
        (await approvals()).map(async ({ computer, secret }) =>
          makeLiveRequest(
            { computer, secret: await cloudViewKey(secret, computer.id) },
            'window',
            nonce(),
          ),
        ),
      );
    },
    /**
     * Asks a computer to change a document, in the conversation of the document or a new one,
     * and gives that conversation. Only a computer can do it.
     */
    async askToChange(
      document: { id: string; title: string; roomId?: string | undefined },
      agentId: string,
      text: string,
    ): Promise<string> {
      // The computer takes the request once it has the document, so that goes first.
      await papers.run(false);
      const known = store.view.workspace.rooms.find(({ id }) => id === document.roomId);
      const roomId = known?.id ?? newId();
      await store.update((next) => {
        const room = known
          ? inviteAgents(next, roomId, [agentId])
          : createRoom(next, {
              id: roomId,
              title: document.title.slice(0, 180),
              agentIds: [agentId],
              createdAt: new Date().toISOString(),
            });
        const said = addMessage(room, roomId, {
          id: newId(),
          role: 'user',
          text,
          createdAt: new Date().toISOString(),
        });
        return askComputer(
          known ? said : linkDocument(said, document.id, roomId),
          roomId,
          [agentId],
          new Date(),
          document.id,
        );
      });
      await sync.run(false);
      wake([agentId]);
      return roomId;
    },
    async addApproval(text: string): Promise<void> {
      const key = approvalKey(text);
      if (!key) throw new Error('This is not the code your computer shows for approving.');
      const others = (await approvals()).filter(({ computer }) => computer.id !== key.computer.id);
      await keepApprovals([...others, key]);
    },
    async removeApproval(computer: string): Promise<void> {
      await keepApprovals((await approvals()).filter((key) => key.computer.id !== computer));
    },
    /** Only says what was decided. A computer checks it and carries it out. */
    async decide(roomId: string, messageId: string, answer: string): Promise<void> {
      const made = await makeDecision(
        store.view.workspace,
        roomId,
        messageId,
        answer,
        await approvals(),
      );
      if (!made) return;
      await store.update((next) => addDecision(next, made));
      void sync.run(false);
    },
    async takeBack(id: string): Promise<void> {
      await store.update((next) => withdrawDecision(next, id));
      void sync.run(false);
    },
    cloud: {
      ...cloud,
      act: sync.act.bind(sync),
      enter: sync.enter.bind(sync),
      email: sync.email.bind(sync),
      otp: sync.otp.bind(sync),
      now: () => sync.run(true),
      returned: () => {
        sync.returned();
        void papers.run(false);
      },
    },
    start,
    wokenUp,
    remind,
    files: platform.files,
    speech: platform.speech,
    async attach(picked: readonly Picked[]): Promise<MessageFile[]> {
      const kept: MessageFile[] = [];
      for (const { uri, name, size } of picked) {
        const file = { id: platform.files.id(), name, size };
        await platform.files.keep(file, uri);
        kept.push(file);
      }
      return kept;
    },
    encrypted: () => platform.encrypted(),
    remindersAvailable: platform.notifier.available,
    syncAvailable: platform.syncAvailable,
    emailSignIn: platform.emailSignIn ?? emailSignIn,

    async saveKey(provider: ProviderId, value: string): Promise<void> {
      const trimmed = value.trim();
      if (!validKey.test(trimmed)) throw new Error('This does not look like a key.');
      await platform.secrets.set(keyName(provider), trimmed);
      publish({ keys: [...new Set([...state.keys, provider])] });
      sync.soon();
      await services.useProvider(provider);
    },
    async removeKey(provider: ProviderId): Promise<void> {
      await platform.secrets.delete(keyName(provider));
      const keys = state.keys.filter((entry) => entry !== provider);
      publish({ keys });
      sync.soon();
      if (keys[0]) await services.useProvider(keys[0]);
    },
    async useProvider(provider: ProviderId, model?: string): Promise<void> {
      await store.update((workspace) => {
        const current = workspace.settings;
        const name =
          model?.trim() ||
          (current.provider === provider && isProvider(current.provider)
            ? current.model
            : providers[provider].defaultModel);
        return current.provider === provider && current.model === name
          ? workspace
          : setSettings(workspace, { provider, model: name });
      });
    },
    /** Answers with the models of the Maxelle plan. */
    async usePlan(): Promise<void> {
      await store.update((workspace) =>
        workspace.settings.provider === planQuota.id
          ? workspace
          : setSettings(workspace, { provider: planQuota.id, model: planQuota.model }),
      );
    },
    async setReminders(on: boolean): Promise<void> {
      if (on && !(await platform.notifier.allow()))
        throw new Error('Allow notifications for Maxelle in the settings of your phone.');
      await store.update((workspace) => setSettings(workspace, { notifications: on }));
      await remind();
    },
    async setHideTitles(hideTitles: boolean): Promise<void> {
      await savePrefs({ hideTitles });
      publish({ hideTitles });
      await remind();
      await glance.refresh();
    },
    async setFollowWork(followWork: boolean): Promise<void> {
      await savePrefs({ followWork });
      publish({ followWork });
      await glance.refresh();
    },
    async setNotify(patch: { notifyAnswers?: boolean; notifyWaiting?: boolean }): Promise<void> {
      const on = Object.values(patch).some(Boolean);
      if (on && !(await platform.notifier.allow()))
        throw new Error('Allow notifications for Maxelle in the settings of your phone.');
      await savePrefs(patch);
      publish(patch);
      await register();
    },
    /** The conversation on the screen, or nothing. */
    view(roomId: string): void {
      viewing = roomId;
    },
    async setWorks(works: Works): Promise<void> {
      await savePrefs({ works });
      publish({ works });
    },
    async dismissSteps(): Promise<void> {
      await savePrefs({ stepsDismissed: true });
      publish({ stepsDismissed: true });
    },
  };
  return services;
}
export type Services = ReturnType<typeof createServices>;

import { setSettings } from '@maxelle/core';
import { CloudSync, type CloudView } from '../../../desktop/ui/cloud-sync';
import { createAccount, type Account, type AccountOptions } from '../logic/account';
import { isProvider, providers, type Options, type ProviderId } from '../logic/provider';
import { alarms, type Alarm } from '../logic/reminders';
import { Replier } from '../logic/replier';
import { PhoneStore, type Storage } from '../logic/store';

export interface Notifier {
  /** False where the system cannot show them. */
  available: boolean;
  /** Asks for permission when needed. */
  allow(): Promise<boolean>;
  replace(alarms: Alarm[], hideTitles: boolean): Promise<void>;
}

export interface Platform {
  storage: Storage;
  /** Whether what is stored is encrypted by the app itself. */
  encrypted(): boolean;
  secrets: AccountOptions['secrets'];
  notifier: Notifier;
  authorize: AccountOptions['authorize'];
  random: AccountOptions['random'];
  fetch: Options['fetch'];
  clientId: string;
  redirectUri: string;
  visible(): boolean;
}

export interface PhoneState {
  /** Providers with a saved key. */
  keys: ProviderId[];
  hideTitles: boolean;
}

const keyName = (provider: ProviderId) => 'key.' + provider;
const prefsKey = 'prefs';

/** Everything the screens work with. The platform parts are handed in, so tests can fake them. */
export function createServices(platform: Platform) {
  const store = new PhoneStore(platform.storage);
  const key = (provider: ProviderId) => platform.secrets.get(keyName(provider));
  const replier = new Replier({ store, key, fetch: platform.fetch });
  const account: Account = createAccount({
    clientId: platform.clientId,
    redirectUri: platform.redirectUri,
    secrets: platform.secrets,
    storage: platform.storage,
    authorize: platform.authorize,
    random: platform.random,
    request: platform.fetch,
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

  let state: PhoneState = { keys: [], hideTitles: false };
  const phone = listeners(() => state);
  const publish = (patch: Partial<PhoneState>) => {
    state = { ...state, ...patch };
    phone.emit();
  };

  let view: CloudView;
  const cloud = listeners(() => view);
  const sync = new CloudSync({
    status: () => account.status(),
    step: (step) => account.step(step),
    enter: (code) => account.enter(code),
    sync: (workspace) => account.sync(workspace),
    keep: (ticket) => account.keep(ticket),
    current: () => store.view.workspace,
    replace: (before, next) => store.replace(before, next),
    changed: () => {
      view = sync.view;
      cloud.emit();
    },
    visible: platform.visible,
  });
  view = sync.view;

  let planned = '';
  let planning: Promise<void> = Promise.resolve();
  function remind(): Promise<void> {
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
    return planning;
  }

  async function start(): Promise<void> {
    await store.load();
    if (store.view.status !== 'ready') return;
    const saved = await platform.storage.read(prefsKey).catch(() => null);
    const keys: ProviderId[] = [];
    for (const provider of Object.keys(providers) as ProviderId[])
      if (await key(provider).catch(() => null)) keys.push(provider);
    publish({ keys, hideTitles: saved ? JSON.parse(saved).hideTitles === true : false });
    let last = store.view.workspace;
    store.subscribe(() => {
      if (store.view.workspace === last) return;
      last = store.view.workspace;
      sync.soon();
      void remind();
    });
    void remind();
    void sync.start();
  }

  return {
    store,
    replier,
    account,
    phone,
    cloud: {
      ...cloud,
      act: sync.act.bind(sync),
      enter: sync.enter.bind(sync),
      now: () => sync.run(true),
      returned: () => sync.returned(),
    },
    start,
    remind,
    encrypted: () => platform.encrypted(),
    remindersAvailable: platform.notifier.available,
    syncAvailable: platform.clientId !== '',

    async saveKey(provider: ProviderId, value: string): Promise<void> {
      const trimmed = value.trim();
      if (!/^[\x21-\x7e]{8,400}$/.test(trimmed)) throw new Error('This does not look like a key.');
      await platform.secrets.set(keyName(provider), trimmed);
      publish({ keys: [...new Set([...state.keys, provider])] });
      await this.useProvider(provider);
    },
    async removeKey(provider: ProviderId): Promise<void> {
      await platform.secrets.delete(keyName(provider));
      const keys = state.keys.filter((entry) => entry !== provider);
      publish({ keys });
      if (keys[0]) await this.useProvider(keys[0]);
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
    async setReminders(on: boolean): Promise<void> {
      if (on && !(await platform.notifier.allow()))
        throw new Error('Allow notifications for Maxelle in the settings of your phone.');
      await store.update((workspace) => setSettings(workspace, { notifications: on }));
      await remind();
    },
    async setHideTitles(hideTitles: boolean): Promise<void> {
      await platform.storage.write({ [prefsKey]: JSON.stringify({ hideTitles }) });
      publish({ hideTitles });
      await remind();
    },
  };
}
export type Services = ReturnType<typeof createServices>;

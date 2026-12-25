import type { Keys } from '../sync/seal.js';
import {
  isObject,
  type ConnectorRegistry,
  type IntegrationRecord,
  type IntegrationStore,
} from './contracts.js';
import { ApiError } from './errors.js';

/** The person's account, as far as sharing a sign-in with the cloud needs it. */
export interface SharedService {
  /** This runtime works in the cloud. */
  worker: boolean;
  /** Whether the person lets Maxelle work in the cloud. Unknown while nobody offers it. */
  works(): boolean | undefined;
  /** Nothing while this device does not sync. */
  keys(): Promise<{ keys: Keys; device: string } | undefined>;
  ask(body: object): Promise<unknown>;
}
type Address = Pick<IntegrationRecord, 'id' | 'url'>;
interface Held {
  /** What the service calls it. */
  name: string;
  version: number;
  /** What the service was not told yet. The value here is then the newest one. */
  owed?: 'save' | 'put' | 'remove';
}
interface Row {
  version?: number;
  sealed?: string;
  yours?: boolean;
  gone?: boolean;
}

const stateKey = 'shared:connections';
const stateScope = 'maxelle:shared';
/** Within this time the other side is not asked whether it renewed the sign-in. */
const trustMs = 60_000;
const patienceMs = 25_000;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Only services on the internet. Google asks for a review of its own before that. */
export function canShare(source: IntegrationRecord, registry: ConnectorRegistry): boolean {
  if (source.kind !== 'mcp' || source.provider === 'local' || !source.url.startsWith('https://'))
    return false;
  const manifest = registry.get(source.provider);
  if (manifest ? manifest.kind !== 'mcp' || manifest.builtin : source.provider !== 'custom')
    return false;
  return !/(^|\.)(google|googleapis)\.com$/.test(new URL(source.url).hostname);
}

/**
 * One sign-in for this computer and the cloud. A renewal key often works once, and using an old
 * one can end the whole sign-in, so a side renews only while the service lets nobody else do it.
 */
export function createShared({
  store,
  registry,
  service,
  now = Date.now,
  waitMs = 1000,
}: {
  store: IntegrationStore;
  registry: ConnectorRegistry;
  service: SharedService;
  now?: () => number;
  waitMs?: number;
}) {
  const looked = new Map<string, number>();
  const turns = new Map<string, Promise<unknown>>();
  let tended = -Infinity;

  const all = () =>
    JSON.parse(store.vault.get(stateKey, stateScope) ?? '{}') as Record<string, Held>;
  const held = (id: string): Held | undefined => {
    const list = all();
    return Object.hasOwn(list, id) ? list[id] : undefined;
  };
  function mark(id: string, value?: Held): void {
    const next = all();
    if (value) next[id] = value;
    else delete next[id];
    store.vault.set(stateKey, stateScope, JSON.stringify(next));
  }
  const find = (id: string): IntegrationRecord | undefined => {
    try {
      return store.get(id);
    } catch {
      return undefined;
    }
  };
  /** One step at a time for each connection. */
  function alone<T>(id: string, work: () => Promise<T>): Promise<T> {
    const next = (turns.get(id) ?? Promise.resolve()).then(work, work);
    const settled = next.catch(() => {});
    turns.set(id, settled);
    void settled.then(() => turns.get(id) === settled && turns.delete(id));
    return next;
  }
  async function keysOf() {
    const found = await service.keys();
    if (!found) throw new ApiError(409, 'Sign in to Maxelle and turn on syncing first.');
    return found;
  }
  /** Without the sync code nothing there can be read again, so the sign-in here stands alone. */
  async function alive(id: string): Promise<Held | undefined> {
    if (held(id) && !(await service.keys())) mark(id);
    return held(id);
  }
  const ask = async (body: object): Promise<Row> => {
    const answer = await service.ask(body);
    return isObject(answer) ? (answer as Row) : {};
  };

  async function sealed(source: IntegrationRecord, name: string): Promise<string> {
    const { keys } = await keysOf();
    const { id, provider, url } = source;
    return keys.seal(name, { id, name: source.name, provider, url, value: store.secret(source) });
  }
  async function opened(name: string, row: Row) {
    const { keys } = await keysOf();
    const value = await keys.open(name, String(row.sealed));
    if (!isObject(value)) throw new Error('Invalid shared connection.');
    return value;
  }
  /** Takes over what the other side renewed. */
  async function adopt(source: Address, before: Held, row: Row): Promise<Held> {
    if (!row.sealed || row.version === undefined || row.version === before.version) return before;
    const { url, value } = await opened(before.name, row);
    if (url === source.url && typeof value === 'string') store.keepSecret(source, value);
    const next = { name: before.name, version: row.version };
    mark(source.id, next);
    return next;
  }
  /** The other side of this connection is not there any more. */
  function ended(id: string): void {
    mark(id);
    if (!service.worker) return;
    if (find(id)) store.remove(id);
    throw new ApiError(404, 'This integration no longer works in the cloud.');
  }

  /** Tells the service what it was not told yet. */
  async function settle(id: string, tries = 1): Promise<void> {
    for (let left = tries; ; left--) {
      const before = held(id);
      if (!before?.owed) return;
      try {
        if (before.owed === 'remove') {
          await ask({ step: 'remove', id: before.name });
          return mark(id);
        }
        const source = find(id);
        if (!source) return mark(id);
        const value = await sealed(source, before.name);
        if (before.owed === 'put') {
          const { keys } = await keysOf();
          const { version = 0 } = await ask({
            step: 'put',
            id: before.name,
            proof: keys.proof,
            sealed: value,
          });
          return mark(id, { name: before.name, version });
        }
        const row = await ask({
          step: 'save',
          id: before.name,
          version: before.version,
          sealed: value,
        });
        if (row.gone) return ended(id);
        // Newer there: an answer to this very save was lost, or the other side was asked first.
        if (row.sealed) return void (await adopt(source, { ...before, version: -1 }, row));
        return mark(id, { name: before.name, version: row.version! });
      } catch (error) {
        if (left <= 1) throw error;
        await pause(waitMs);
      }
    }
  }

  async function takeBackOne(id: string): Promise<void> {
    const before = held(id);
    if (!before) return;
    const source = find(id);
    const row = await ask({ step: 'remove', id: before.name });
    if (source && !before.owed) await adopt(source, before, row);
    mark(id);
  }

  const shared = {
    /** Whether it works in the cloud too. Nothing when that cannot be chosen for it. */
    view(source: IntegrationRecord): 'on' | 'off' | 'closed' | undefined {
      const works = service.works();
      if (service.worker || works === undefined || !canShare(source, registry)) return undefined;
      if (!works) return 'closed';
      const now = held(source.id);
      return now && now.owed !== 'remove' ? 'on' : 'off';
    },
    set(source: IntegrationRecord, on: boolean): Promise<void> {
      return alone(source.id, async () => {
        const { id } = source;
        if (!on) return takeBackOne(id);
        if (!canShare(source, registry))
          throw new ApiError(400, 'This integration works on this computer only.');
        if (!service.works())
          throw new ApiError(409, 'Turn on Work in the cloud in Settings first.');
        const { keys, device } = await keysOf();
        const before = held(id);
        const name = await keys.name(`connection:${device}:${id}`);
        mark(id, { name, version: before?.version ?? 0, owed: 'put' });
        try {
          await settle(id);
        } catch (error) {
          mark(id, before);
          throw error;
        }
      });
    },
    /** The person signed in again, gave another key or changed the name. */
    changed(id: string): Promise<void> {
      return alone(id, async () => {
        const before = held(id);
        if (!before) return;
        mark(id, { ...before, owed: 'put' });
        // Sent with the next sync when the service does not answer now.
        await settle(id).catch(() => {});
      });
    },
    /** The connection is removed here, so the cloud must not keep it. */
    forget(id: string): Promise<void> {
      return alone(id, async () => {
        const before = held(id);
        if (!before) return;
        mark(id, { ...before, owed: 'remove' });
        await settle(id).catch(() => {});
      });
    },
    /** Before a sign-in is used: the other side may have renewed it. */
    fresh(source: Address): Promise<void> {
      return alone(source.id, async () => {
        const before = await alive(source.id);
        if (!before || before.owed) return;
        if (now() - (looked.get(source.id) ?? -Infinity) < trustMs) return;
        let row: Row;
        try {
          row = await ask({ step: 'look', id: before.name, version: before.version });
        } catch {
          // What is here still works until it ends.
          return;
        }
        looked.set(source.id, now());
        if (row.gone) return ended(source.id);
        await adopt(source, before, row);
      });
    },
    /** Runs `work` while nobody else may renew this sign-in, or finds it renewed already. */
    renew(source: Address, valid: () => boolean, work: () => Promise<void>) {
      return alone(source.id, async () => {
        const { id } = source;
        const until = Date.now() + patienceMs;
        while (await alive(id)) {
          let row: Row;
          try {
            await settle(id);
            if (!held(id) || valid()) break;
            row = await ask({ step: 'take', id: held(id)!.name });
          } catch (error) {
            if (error instanceof ApiError && error.status === 404) throw error;
            // A sign-in made just now is known to nobody else.
            if (held(id)?.owed === 'put') break;
            throw new ApiError(
              503,
              'This sign-in is shared with the cloud, and Maxelle could not reach it to renew it. Try again in a moment.',
            );
          }
          if (row.gone) {
            ended(id);
            break;
          }
          const mine = await adopt(source, held(id)!, row);
          const free = () => ask({ step: 'free', id: mine.name }).catch(() => ({}));
          if (row.yours) {
            if (valid()) return void (await free());
            // Said first, so that a crash after the renewal does not lose which one is newest.
            mark(id, { ...mine, owed: 'save' });
            try {
              await work();
            } catch (error) {
              mark(id, mine);
              await free();
              throw error;
            }
            return settle(id, 3).catch(() => {});
          }
          if (valid()) return;
          if (Date.now() > until)
            throw new ApiError(
              503,
              service.worker
                ? 'The computer is renewing this sign-in. It works here again once that is done.'
                : 'The cloud is renewing this sign-in. Try again in a minute.',
            );
          await pause(waitMs);
        }
        if (!valid()) await work();
      });
    },
    /** Everything comes back to this computer, with what the cloud renewed. */
    async takeBack(): Promise<void> {
      for (const id of Object.keys(all()))
        await alone(id, async () => {
          for (let tries = 3; tries; tries--)
            try {
              return await takeBackOne(id);
            } catch {
              await pause(waitMs);
            }
        });
    },
    /** With every sync: a computer sends what it owes, the cloud takes what it was given. */
    async tend(): Promise<void> {
      if (!service.worker) {
        for (const [id, { owed }] of Object.entries(all()))
          if (service.works() === false) await alone(id, () => takeBackOne(id)).catch(() => {});
          else if (owed) await alone(id, () => settle(id)).catch(() => {});
        return;
      }
      if (now() - tended < trustMs) return;
      const answer = await service.ask({ step: 'list' });
      tended = now();
      const rows = isObject(answer) && Array.isArray(answer.connections) ? answer.connections : [];
      const given = rows.filter(isObject).map((row) => ({ ...row, name: String(row.id) }));
      for (const [id, { name }] of Object.entries(all()))
        if (!given.some((row) => row.name === name)) {
          mark(id);
          if (find(id)) store.remove(id);
        }
      for (const row of given)
        // One that cannot be read here must not take the others along.
        await take(row).catch(() => {});
    },
  };

  /** Adds a connection to the memory of the cloud, or renews the one that is there. */
  async function take(row: Row & { name: string }): Promise<void> {
    const known = Object.entries(all()).find(([, { name }]) => name === row.name);
    if (known) {
      const [id] = known;
      return alone(id, async () => {
        const before = held(id);
        const source = find(id);
        if (source && before && !before.owed) await adopt(source, before, row);
      });
    }
    const { id: wanted, name, provider, url, value } = await opened(row.name, row);
    if (typeof wanted !== 'string' || typeof url !== 'string' || typeof provider !== 'string')
      return;
    // Two computers may share the same service. One of them is enough.
    if (store.list().some((one) => one.url === url)) return;
    const id = find(wanted)
      ? `${wanted.slice(0, 50)}-${row.name
          .toLowerCase()
          .replace(/[^a-z0-9]/g, '')
          .slice(0, 8)}`
      : wanted;
    store.install({ id, name, provider, kind: 'mcp', url });
    const source = store.get(id);
    if (!canShare(source, registry)) return store.remove(id);
    if (typeof value === 'string') store.keepSecret(source, value);
    mark(id, { name: row.name, version: row.version! });
    looked.set(id, now());
  }
  return shared;
}
export type Shared = ReturnType<typeof createShared>;

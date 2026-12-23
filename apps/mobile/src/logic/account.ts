import { sha256 } from '@noble/hashes/sha2.js';
import { parseWorkspace, reminders, type Workspace } from '@maxelle/core';
import { cloud } from '../../../../packages/sync/cloud.js';
import {
  freshState,
  synchronize,
  type SyncAnswer,
  type SyncState,
  type Vault,
} from '../../../../packages/sync/engine.js';
import { takeParcel } from '../../../../packages/sync/parcel.js';
import { planOf, type Plan } from '../../../../packages/sync/plan.js';
import { createCode, openKeys } from '../../../../packages/sync/seal.js';
import type { Storage } from './store.js';

/** The phone's side of the account. It follows packages/runtime/account.ts of the desktop. */
export interface AccountOptions {
  clientId: string;
  redirectUri: string;
  /** The system's key store. */
  secrets: {
    get(name: string): Promise<string | null>;
    set(name: string, value: string): Promise<void>;
    delete(name: string): Promise<void>;
  };
  storage: Storage;
  /** Shows the sign-in page. Gives the address it came back to, or nothing when closed. */
  authorize(url: string, redirectUri: string): Promise<string | undefined>;
  random(size: number): Uint8Array;
  request: (url: string, init: RequestInit) => Promise<Response>;
}
export interface AccountStatus {
  state: 'off' | 'signing-in' | 'code' | 'on';
  label: string;
  error: string;
  /** Whether API keys are part of the encrypted copy. */
  keys: boolean;
  plan: Plan;
}
interface Session {
  user: string;
  label: string;
  access: string;
  refresh: string;
  expires: number;
}
export class AccountError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const early = 60_000;
const alertLimit = 200;
const offline = 'Maxelle could not reach the sync service. It tries again later.';
const stateKey = 'sync';
const pushKey = 'push';
const deviceKey = 'device';

const base64url = (value: Uint8Array) =>
  btoa(String.fromCharCode(...value))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
const hash = (text: string) => base64url(sha256(new TextEncoder().encode(text)));

/** The token came straight from the issuer over TLS, so its signature adds nothing here. */
function claims(token: unknown): Record<string, unknown> {
  if (typeof token !== 'string') return {};
  try {
    const part = (token.split('.')[1] ?? '').replaceAll('-', '+').replaceAll('_', '/');
    const bytes = Uint8Array.from(atob(part), (letter) => letter.charCodeAt(0));
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const form = (fields: Record<string, string>) =>
  Object.entries(fields)
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
    .join('&');

export function createAccount(options: AccountOptions) {
  const { clientId, redirectUri, secrets, storage, request } = options;
  let error = '';
  let signingIn = false;
  let renewal: Promise<Session> | undefined;
  let pending: { ticket: string; state: SyncState; workspace: Workspace } | undefined;
  let planned = '';

  const read = async <T>(name: string): Promise<T | undefined> => {
    const value = await secrets.get('account.' + name);
    return value === null ? undefined : (JSON.parse(value) as T);
  };
  const write = (name: string, value: unknown) =>
    secrets.set('account.' + name, JSON.stringify(value));
  const drop = async (...names: string[]) => {
    for (const name of names) await secrets.delete('account.' + name);
  };
  const forgetCopy = async () => {
    pending = undefined;
    planned = '';
    await drop('code');
    await storage.write({ [stateKey]: null, [pushKey]: null });
  };

  async function limited(url: string, init: RequestInit, time: number): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), time);
    try {
      return await request(url, { ...init, redirect: 'error', signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  async function token(body: Record<string, string>): Promise<Record<string, unknown>> {
    let response: Response;
    let answer: unknown;
    try {
      response = await limited(
        cloud.issuer + '/oauth/token',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: form({ client_id: clientId, ...body }),
        },
        20_000,
      );
      answer = await response.json().catch(() => undefined);
    } catch {
      throw new AccountError(503, offline);
    }
    if (response.status >= 500 || response.status === 429) throw new AccountError(503, offline);
    const record = answer as Record<string, unknown> | undefined;
    if (!response.ok || typeof record?.access_token !== 'string')
      throw new AccountError(401, 'Sign in again to keep syncing.');
    return record;
  }

  async function keepSession(answer: Record<string, unknown>, before?: Session): Promise<Session> {
    const person = claims(answer.id_token);
    const session: Session = {
      user: String(person.sub ?? before?.user ?? ''),
      label: String(person.email ?? before?.label ?? '').slice(0, 200),
      access: String(answer.access_token),
      refresh: String(answer.refresh_token ?? before?.refresh ?? ''),
      expires: Date.now() + (Number(answer.expires_in) || 3600) * 1000,
    };
    await write('session', session);
    return session;
  }

  /** A refresh token works once, so callers share one renewal. */
  async function session(): Promise<Session> {
    const saved = await read<Session>('session');
    if (!saved) throw new AccountError(401, 'Sign in to sync.');
    if (saved.expires - early > Date.now()) return saved;
    renewal ??= token({ grant_type: 'refresh_token', refresh_token: saved.refresh })
      .then(async (answer) => {
        if ((await read<Session>('session'))?.refresh !== saved.refresh)
          throw new AccountError(401, 'Sign in to sync.');
        return keepSession(answer, saved);
      })
      .catch(async (reason: unknown) => {
        if (reason instanceof AccountError && reason.status === 401) {
          await drop('session');
          error = reason.message;
        }
        throw reason;
      })
      .finally(() => {
        renewal = undefined;
      });
    return renewal;
  }

  async function call(method: string, path: string, body?: unknown): Promise<unknown> {
    const { access } = await session();
    let response: Response;
    let answer: unknown;
    try {
      response = await limited(
        cloud.origin + path,
        {
          method,
          headers: {
            Authorization: 'Bearer ' + access,
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
        40_000,
      );
      answer = await response.json();
    } catch {
      throw new AccountError(503, offline);
    }
    if (response.ok) return answer;
    if (response.status === 410) {
      await forgetCopy();
      await drop('session');
      error = 'The synced copy was deleted. Everything on this phone is still here.';
      throw new AccountError(410, error);
    }
    const said = (answer as { error?: unknown } | undefined)?.error;
    throw new AccountError(
      response.status,
      (typeof said === 'string' ? said : offline).slice(0, 200),
    );
  }
  const send = (body: unknown) => call('POST', '/api/sync', body) as Promise<SyncAnswer>;

  async function status(): Promise<AccountStatus> {
    const saved = await read<Session>('session');
    return {
      state: signingIn ? 'signing-in' : !saved ? 'off' : (await read('code')) ? 'on' : 'code',
      label: saved?.label ?? '',
      error,
      keys: (await read<boolean>('keys')) !== false,
      plan: planOf(await read('plan')),
    };
  }

  /** Looked up at most once an hour. Without an answer the last known plan stays. */
  let planChecked = 0;
  async function currentPlan(): Promise<Plan> {
    if (Date.now() - planChecked > 60 * 60_000) {
      planChecked = Date.now();
      const answer = (await call('GET', '/api/account').catch(() => undefined)) as
        | { plan?: unknown }
        | undefined;
      if (answer?.plan !== undefined) await write('plan', planOf(answer.plan));
    }
    return planOf(await read('plan'));
  }

  /** Tells the service when reminders are due. What they say is sealed. */
  async function plan(workspace: Workspace, code: string): Promise<void> {
    const now = new Date().toISOString();
    const next = reminders(workspace)
      .filter(({ at }) => at > now)
      .sort((a, b) => a.at.localeCompare(b.at))
      .slice(0, alertLimit);
    const mark = hash(JSON.stringify(next));
    if (planned === mark) return;
    const keys = await openKeys(code);
    const alerts = await Promise.all(
      next.map(async ({ id, kind, recordId, title, at }) => {
        const name = await keys.name('alert:' + id);
        return { id: name, due: at, sealed: await keys.seal(name, { kind, recordId, title, at }) };
      }),
    );
    await call('POST', '/api/alerts', { proof: keys.proof, alerts });
    planned = mark;
  }

  async function signIn(): Promise<void> {
    if (!clientId) throw new AccountError(503, 'Syncing is not available on the phone yet.');
    const verifier = base64url(options.random(48));
    const state = base64url(options.random(24));
    const url =
      cloud.issuer +
      '/oauth/authorize?' +
      form({
        response_type: 'code',
        client_id: clientId,
        redirect_uri: redirectUri,
        scope: 'openid profile email offline_access',
        state,
        code_challenge: hash(verifier),
        code_challenge_method: 'S256',
      });
    signingIn = true;
    error = '';
    try {
      const back = await options.authorize(url, redirectUri);
      if (!back) return;
      const query = new Map(
        (back.split('?')[1] ?? '')
          .split('#')[0]!
          .split('&')
          .map((pair) => pair.split('=').map(decodeURIComponent) as [string, string]),
      );
      if (query.get('state') !== state) throw new AccountError(400, 'Signing in did not work.');
      const code = query.get('code');
      if (!code) throw new AccountError(400, 'Signing in was cancelled.');
      const next = await keepSession(
        await token({
          grant_type: 'authorization_code',
          code,
          redirect_uri: redirectUri,
          code_verifier: verifier,
        }),
      );
      // A code and a history of another person must not touch this one's copy.
      if ((await read<string>('owner')) !== next.user) await forgetCopy();
      await write('owner', next.user);
      if (!(await read('code'))) {
        // Without a copy on the service this is the first device, so it makes the code.
        const { exists } = (await call('GET', '/api/account')) as { exists: boolean };
        if (!exists) {
          await forgetCopy();
          await write('code', await createCode());
        }
      }
    } catch (reason) {
      await drop('session');
      error =
        reason instanceof AccountError ? reason.message : 'Signing in did not work. Try again.';
      throw new AccountError(reason instanceof AccountError ? reason.status : 500, error);
    } finally {
      signingIn = false;
    }
  }

  async function leave(): Promise<AccountStatus> {
    const saved = await read<Session>('session');
    error = '';
    await forgetCopy();
    planChecked = 0;
    await drop('session', 'owner', 'plan');
    if (saved)
      await limited(
        cloud.issuer + '/oauth/token/revoke',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: form({ client_id: clientId, token: saved.refresh }),
        },
        5000,
      ).catch(() => {});
    return status();
  }

  return {
    status,
    async step(
      step: 'sign-in' | 'cancel' | 'leave' | 'erase' | 'keys-on' | 'keys-off',
    ): Promise<AccountStatus> {
      if (step === 'sign-in') await signIn();
      else if (step === 'keys-on') await drop('keys');
      else if (step === 'keys-off') await write('keys', false);
      else if (step === 'leave') return leave();
      else if (step === 'erase') {
        await call('DELETE', '/api/account');
        return leave();
      }
      return status();
    },
    /** For the person to read. Asked for by a tap, never sent anywhere. */
    reveal: async () => (await read<string>('code')) ?? '',
    async enter(typed: string): Promise<AccountStatus> {
      const code = typed.slice(0, 100);
      const keys = await openKeys(code).catch(() => {
        throw new AccountError(400, 'This is not a sync code. Check it for a typing mistake.');
      });
      try {
        await send({ proof: keys.proof, cursor: 0, push: [] });
      } catch (reason) {
        if (reason instanceof AccountError && reason.status === 409)
          throw new AccountError(400, 'This code belongs to a different account.');
        throw reason;
      }
      await forgetCopy();
      await write('code', code);
      error = '';
      return status();
    },
    /** `held` are the API keys of this phone. The answer names those that changed elsewhere. */
    async sync(
      workspace: Workspace,
      held: Vault,
    ): Promise<{
      ticket: string;
      workspace?: Workspace;
      plan: Plan;
      apiKeys: Record<string, string | null>;
    }> {
      const code = await read<string>('code');
      if (!code) throw new AccountError(409, 'Syncing is off.');
      try {
        const keys = await openKeys(code);
        const saved = await storage.read(stateKey);
        const before = saved === null ? freshState() : (JSON.parse(saved) as SyncState);
        const own = parseWorkspace(workspace);
        const shared = (await read<boolean>('keys')) !== false;
        const result = await synchronize(own, before, keys, send, shared ? held : undefined);
        if ((await read<string>('code')) !== code) throw new AccountError(409, 'Syncing is off.');
        error = '';
        const ticket = base64url(options.random(16));
        pending = { ticket, state: result.state, workspace: result.workspace };
        const changed = shared
          ? held.names.filter((name) => held.values[name] !== result.vault[name])
          : [];
        return {
          ticket,
          plan: await currentPlan(),
          ...(result.workspace !== own ? { workspace: result.workspace } : {}),
          apiKeys: Object.fromEntries(changed.map((name) => [name, result.vault[name] ?? null])),
        };
      } catch (reason) {
        if (reason instanceof AccountError) {
          if (reason.status === 409 && (await read('code'))) {
            await forgetCopy();
            error = 'This account now uses a different sync code.';
          }
          throw reason;
        }
        throw new AccountError(500, 'The synced data could not be combined. Nothing was changed.');
      }
    },
    /** A file the computer left for this phone, as base64. Nothing means it is gone. */
    async takeFile(id: string, parts: number): Promise<string | undefined> {
      const code = await read<string>('code');
      if (!code) throw new AccountError(409, 'Syncing is off.');
      const post = (body: Record<string, unknown>) => call('POST', '/api/files', body);
      return takeParcel(await openKeys(code), post, id, parts);
    },
    /**
     * Tells the service where to push. `held` are the reminders this phone shows by itself, so
     * the service leaves those out. Nothing is sent while neither has changed.
     */
    async register(token: string, held: string[]): Promise<void> {
      const code = await read<string>('code');
      if (!code) return;
      const mark = hash(JSON.stringify([token, held]));
      if ((await storage.read(pushKey)) === mark) return;
      const keys = await openKeys(code);
      let id = await storage.read(deviceKey);
      if (!id) {
        id = base64url(options.random(16));
        await storage.write({ [deviceKey]: id });
      }
      const have = await Promise.all(held.map((alert) => keys.name('alert:' + alert)));
      await call('POST', '/api/devices', { proof: keys.proof, id, token, have });
      await storage.write({ [pushKey]: mark });
    },
    /** The next registration is sent again, also an unchanged one. */
    unregister: () => storage.write({ [pushKey]: null }),
    /** The workspace is saved, so this is what both sides agree on. */
    async keep(ticket: string): Promise<void> {
      if (!pending || pending.ticket !== ticket) return;
      const { state, workspace } = pending;
      pending = undefined;
      await storage.write({ [stateKey]: JSON.stringify(state) });
      const code = await read<string>('code');
      // The data is safe already. The times go again with the next change.
      if (code) await plan(workspace, code).catch(() => {});
    },
  };
}
export type Account = ReturnType<typeof createAccount>;

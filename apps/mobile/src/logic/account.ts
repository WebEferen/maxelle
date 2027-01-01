import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { nextRunOn, parseWorkspace, reminders, type Workspace } from '@maxelle/core';
import {
  authorizeUrl,
  createCodeSignIn,
  emailOf,
  exchangeApple,
  exchangeCode,
  renew,
  resendMs,
  sendCode,
  signInWithPassword,
  signOut,
  SignInError,
  type Provider,
  type Send,
  type Tokens,
} from '../../../../packages/sync/auth.js';
import { cloud, emailSignIn } from '../../../../packages/sync/cloud.js';
import {
  freshState,
  synchronize,
  type SyncAnswer,
  type SyncState,
} from '../../../../packages/sync/engine.js';
import { takeParcel } from '../../../../packages/sync/parcel.js';
import {
  freshDocuments,
  syncDocuments,
  type DocumentState,
  type DocumentStore,
  type DocumentTransport,
} from '../../../../packages/sync/documents.js';
import type { DocumentSyncRequest } from '../../../desktop/ui/document-sync.js';
import type { ChatRequest } from '../../../../packages/sync/models.js';
import {
  planOf,
  type Billing,
  type Plan,
  billingOf,
  cloudWorkOf,
  type CloudWork,
  computerHours,
  documentSpace,
} from '../../../../packages/sync/plan.js';
import type { AccountUsage } from './usage.js';
import type { BotMeeting } from '../../../../packages/sync/meeting.js';
import { createCode, openKeys } from '../../../../packages/sync/seal.js';
import type { Storage } from './store.js';

/** The phone's side of the account. It follows packages/runtime/account.ts of the desktop. */
export interface AccountOptions {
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
  /** Sign in with Apple, on an iPhone. Gives a token that names the nonce, or nothing when closed. */
  apple?: ((nonce: string) => Promise<string | undefined>) | undefined;
  random(size: number): Uint8Array;
  request: (url: string, init: RequestInit) => Promise<Response>;
  emailSignIn?: boolean;
}
export interface AccountStatus {
  state: 'off' | 'signing-in' | 'code' | 'on';
  label: string;
  error: string;
  /** The phone never takes the API keys other devices share. */
  keys: false;
  plan: Plan;
  /** As the service last said. Only read, nothing is sold on a phone. */
  billing?: Billing;
  /** Whether Maxelle may work in the cloud. Missing while the service does not offer it. */
  work?: CloudWork;
  /** Set while the code from an email is awaited. */
  mail?: { email: string; resendAt: number };
}
interface Session {
  user: string;
  label: string;
  access: string;
  refresh: string;
  expires: number;
  /** Missing on a session of the sign-in used before Supabase, which nothing renews. */
  provider?: 'supabase';
}
export class AccountError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const early = 60_000;
const moveMs = 10 * 60_000;
const alertLimit = 200;
const offline = 'Maxelle could not reach the sync service. It tries again later.';
const stateKey = 'sync';
const pushKey = 'push';
const deviceKey = 'device';
const documentsKey = 'documents.sync';
/** The words of documents as the person last read them, to show what changed since. */
const readKey = 'documents.read';
const mostRead = 20;
const mostWords = 100_000;

const base64url = (value: Uint8Array) =>
  btoa(String.fromCharCode(...value))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
const hash = (text: string) => base64url(sha256(new TextEncoder().encode(text)));

export function createAccount(options: AccountOptions) {
  const { redirectUri, secrets, storage, request } = options;
  const needEmail = () => {
    if (!(options.emailSignIn ?? emailSignIn))
      throw new AccountError(404, 'Signing in with email is not available.');
  };
  let error = '';
  /** Changes whenever the session begins or ends, so late answers of an earlier one are dropped. */
  let sessionGeneration = 0;
  let changingSession = 0;
  /** The store answers later, so saving a plan and clearing the account take turns. */
  let planQueue: Promise<unknown> = Promise.resolve();
  function inPlanOrder<T>(job: () => Promise<T>): Promise<T> {
    const result = planQueue.then(job, job);
    planQueue = result.catch(() => undefined);
    return result;
  }
  let signingIn = false;
  let renewal: Promise<Session> | undefined;
  let mail: { email: string; resendAt: number } | undefined;
  let pending: { ticket: string; state: SyncState; workspace: Workspace } | undefined;
  let planned = '';
  let arrived: { ticket: string; state: DocumentState } | undefined;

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
    arrived = undefined;
    planned = '';
    await drop('code');
    await storage.write({
      [stateKey]: null,
      [pushKey]: null,
      [documentsKey]: null,
      [readKey]: null,
    });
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

  const send: Send = (url, init, ms) => limited(url, init, ms);
  const withCode = createCodeSignIn(send);

  async function keepTokens(tokens: Tokens, before?: Session): Promise<Session> {
    const session: Session = {
      user: tokens.user || (before?.user ?? ''),
      label: tokens.email || (before?.label ?? ''),
      access: tokens.access,
      refresh: tokens.refresh,
      expires: Date.now() + tokens.lasts * 1000,
      provider: 'supabase',
    };
    await write('session', session);
    return session;
  }

  /** A refresh token works once, so callers share one renewal. */
  async function session(): Promise<Session> {
    const saved = await read<Session>('session');
    if (!saved) throw new AccountError(401, 'Sign in to sync.');
    if (saved.provider && saved.expires - early > Date.now()) return saved;
    const next = async (): Promise<() => Promise<Session>> => {
      if (!saved.provider) throw new AccountError(401, 'Sign in again to keep syncing.');
      const tokens = await renew(send, saved.refresh).catch((reason: unknown) => {
        const over = reason instanceof SignInError && reason.status === 401;
        throw over ? new AccountError(401, reason.message) : new AccountError(503, offline);
      });
      return () => keepTokens(tokens, saved);
    };
    const mine = async () => (await read<Session>('session'))?.refresh === saved.refresh;
    renewal ??= next()
      .then(async (keep) => {
        if (!(await mine())) throw new AccountError(401, 'Sign in to sync.');
        return keep();
      })
      .catch(async (reason: unknown) => {
        if (reason instanceof AccountError && reason.status === 401 && (await mine())) {
          sessionGeneration++;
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
    const generation = sessionGeneration;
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
      const deleted = 'The synced copy was deleted. Everything on this phone is still here.';
      if (generation === sessionGeneration) {
        sessionGeneration++;
        changingSession++;
        try {
          await forgetCopy();
          await inPlanOrder(() => drop('session'));
          error = deleted;
        } finally {
          changingSession--;
        }
      }
      throw new AccountError(410, deleted);
    }
    const said = (answer as { error?: unknown } | undefined)?.error;
    throw new AccountError(
      response.status,
      (typeof said === 'string' ? said : offline).slice(0, 200),
    );
  }
  async function reading() {
    const code = await read<string>('code');
    if (!code) throw new AccountError(409, 'Syncing is off.');
    const post = (body: object) => call('POST', '/api/documents', body);
    return { keys: await openKeys(code), post };
  }
  function storageAddress(url: string): string {
    if (!url.startsWith(cloud.storage + '/'))
      throw new AccountError(502, 'The address of the storage was not safe to open.');
    return url;
  }
  const refused = (status: number) =>
    // A refused address is asked for again, so it must not read like a refusal of the account.
    Object.assign(new Error('The storage did not take the document.'), {
      status: status >= 500 ? status : 502,
    });
  const documentTransport: DocumentTransport = {
    post: (body) => call('POST', '/api/documents', body),
    async put(url, body) {
      // The phone cannot send a body while it is made, so it is put together first.
      const chunks: Uint8Array[] = [];
      const reader = body.getReader();
      for (let part = await reader.read(); !part.done; part = await reader.read())
        chunks.push(part.value);
      const whole = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
      let at = 0;
      for (const chunk of chunks) {
        whole.set(chunk, at);
        at += chunk.length;
      }
      const response = await limited(
        storageAddress(url),
        { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: whole },
        moveMs,
      );
      if (!response.ok) throw refused(response.status);
    },
    async get(url, from) {
      const response = await limited(
        storageAddress(url),
        from ? { headers: { Range: `bytes=${from}-` } } : {},
        moveMs,
      );
      if (!response.ok) throw refused(response.status);
      const data = new Uint8Array(await response.arrayBuffer());
      return {
        from: response.status === 206 ? from : 0,
        body: (async function* () {
          yield data;
        })(),
      };
    },
  };
  const push = (body: unknown) => call('POST', '/api/sync', body) as Promise<SyncAnswer>;

  /** Names this phone, to the service that pushes and to the other devices. */
  async function deviceId(): Promise<string> {
    let id = await storage.read(deviceKey);
    if (!id) {
      id = base64url(options.random(16));
      await storage.write({ [deviceKey]: id });
    }
    return id;
  }

  async function status(): Promise<AccountStatus> {
    const saved = await read<Session>('session');
    const billing = billingOf(await read('billing'));
    const work = await read<CloudWork>('work');
    return {
      state: signingIn ? 'signing-in' : !saved ? 'off' : (await read('code')) ? 'on' : 'code',
      label: saved?.label ?? '',
      error,
      keys: false,
      plan: planOf(await read('plan')),
      ...(saved && billing ? { billing } : {}),
      ...(saved && work ? { work } : {}),
      ...(mail && !saved ? { mail } : {}),
    };
  }

  async function keepPlan(answer: { plan?: unknown; billing?: unknown }): Promise<void> {
    if (answer.plan !== undefined) await write('plan', planOf(answer.plan));
    if (answer.billing !== undefined) await write('billing', answer.billing);
  }

  /** Looked up at most once an hour. Without an answer the last known plan stays. */
  let planChecked = 0;
  let planSequence = 0;
  let appliedPlan = 0;
  let workSequence = 0;
  let changingWork = 0;
  interface PlanLookup {
    generation: number;
    forced: boolean;
    pending: boolean;
    promise: Promise<void>;
  }
  let latestPlan: PlanLookup | undefined;

  function lookupPlan(forced: boolean): PlanLookup {
    const generation = sessionGeneration;
    const sequence = ++planSequence;
    const workAt = workSequence;
    const workChanging = changingWork > 0;
    planChecked = Date.now();
    const lookup: PlanLookup = { generation, forced, pending: true, promise: Promise.resolve() };
    latestPlan = lookup;
    lookup.promise = (async () => {
      try {
        const answer = (await call('GET', '/api/account').catch(() => undefined)) as
          | { plan?: unknown; billing?: unknown; work?: unknown }
          | undefined;
        if (!answer || generation !== sessionGeneration) return;
        await inPlanOrder(async () => {
          // Neither an earlier session nor an earlier request writes over what is known now.
          if (generation !== sessionGeneration || changingSession > 0 || sequence <= appliedPlan)
            return;
          appliedPlan = sequence;
          await keepPlan(answer);
          if (!workChanging && workAt === workSequence) {
            const works = cloudWorkOf(answer.work);
            if (works) await write('work', works);
            else await drop('work');
          }
        });
      } finally {
        lookup.pending = false;
      }
    })();
    return lookup;
  }

  async function currentPlan(force = false): Promise<Plan> {
    const generation = sessionGeneration;
    const active =
      latestPlan?.pending && latestPlan.generation === generation ? latestPlan : undefined;
    if (active && (!force || active.forced)) {
      await active.promise;
    } else if (force || Date.now() - planChecked > 60 * 60_000) {
      await lookupPlan(force).promise;
    }
    // A newer lookup may have begun meanwhile. The caller gets its result.
    while (
      generation === sessionGeneration &&
      latestPlan?.pending &&
      latestPlan.generation === generation
    ) {
      await latestPlan.promise;
    }
    return planOf(await read('plan'));
  }

  /** The person asked, so the hour of caching gives way and the service is asked now. */
  async function refresh(): Promise<AccountStatus> {
    const generation = sessionGeneration;
    if ((await read('session')) && generation === sessionGeneration) await currentPlan(true);
    return status();
  }

  let toldDue: string | undefined;
  /** The cloud sleeps until then, so it has to know when the person changed something. */
  async function planWork(workspace: Workspace): Promise<void> {
    const held = await read<CloudWork>('work');
    if (!held?.on || !held.device) return;
    const due = nextRunOn(workspace, held.device.id) ?? '';
    if (due === toldDue) return;
    await call('POST', '/api/worker', { step: 'due', due });
    toldDue = due;
  }

  /** The code goes along only when the person turns it on. The service seals it. */
  async function letWork(on: boolean): Promise<void> {
    const generation = sessionGeneration;
    const code = await read<string>('code');
    if (on && !code) throw new AccountError(409, 'Syncing is off.');
    const { timeZone: zone } = new Intl.DateTimeFormat().resolvedOptions();
    workSequence++;
    changingWork++;
    try {
      const answer = await call(
        'POST',
        '/api/worker',
        on ? { step: 'on', code, zone } : { step: 'off' },
      );
      await inPlanOrder(async () => {
        if (generation !== sessionGeneration || changingSession > 0) return;
        await write('work', cloudWorkOf(answer) ?? { on });
        toldDue = undefined;
      });
    } finally {
      changingWork--;
      workSequence++;
    }
  }

  /** Asked for only while somebody looks. */
  async function usage(): Promise<AccountUsage | undefined> {
    if (!(await read('session'))) return undefined;
    const answer = (await call('GET', '/api/account')) as { plan?: unknown; billing?: unknown };
    const plan = planOf(answer.plan ?? (await read('plan')));
    // 'status' only reads. It never starts the computer or keeps it on.
    const computer = computerHours[plan]
      ? ((await call('POST', '/api/computer', { step: 'status' }).catch(() => undefined)) as
          | { secondsLeft?: unknown }
          | undefined)
      : undefined;
    const left = computer?.secondsLeft;
    // The size of the copy comes with any page of its list.
    const listed =
      documentSpace[plan] && (await read('code'))
        ? await reading()
            .then(({ keys, post }) => post({ proof: keys.proof, step: 'list', cursor: 0 }))
            .catch(() => undefined)
        : undefined;
    const { used, space } = (listed ?? {}) as { used?: unknown; space?: unknown };
    return {
      ...(typeof used === 'number' && typeof space === 'number' && space > 0
        ? { documents: { used, space } }
        : {}),
      plan,
      billing: billingOf(answer.billing),
      ...(typeof left === 'number' ? { computerSeconds: left } : {}),
    };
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

  /** Says what went wrong where the person can read it, in words that are meant for them. */
  async function attempting(work: () => Promise<void>): Promise<void> {
    error = '';
    try {
      await work();
    } catch (reason) {
      const known = reason instanceof AccountError || reason instanceof SignInError;
      error = known ? reason.message : 'Signing in did not work. Try again.';
      throw new AccountError(known ? reason.status : 500, error);
    }
  }

  /**
   * Whose copy this phone holds is told by the id of the account, which stays the same when the
   * way of signing in changes.
   */
  async function welcome(tokens: Tokens): Promise<void> {
    sessionGeneration++;
    changingSession++;
    try {
      await inPlanOrder(async () => {});
      const next = await keepTokens(tokens);
      const answer = (await call('GET', '/api/account')) as {
        exists: boolean;
        id?: string;
        plan?: unknown;
        billing?: unknown;
      };
      const owner = answer.id ?? next.user;
      await inPlanOrder(async () => {
        if ((await read<string>('owner')) !== owner) await drop('plan', 'billing', 'work');
        await keepPlan(answer);
      });
      // A code and a history of another person must not touch this one's copy.
      if ((await read<string>('owner')) !== owner) await forgetCopy();
      await write('owner', owner);
      // Without a copy on the service this is the first device, so it makes the code.
      if (!(await read('code')) && !answer.exists) {
        await forgetCopy();
        await write('code', await createCode());
      }
      mail = undefined;
    } catch (reason) {
      sessionGeneration++;
      await inPlanOrder(() => drop('session'));
      throw reason;
    } finally {
      changingSession--;
      // Lookups begun while signing in must not write over the plan of the new session.
      appliedPlan = planSequence;
      planChecked = 0;
    }
  }

  function signIn(provider: Provider): Promise<void> {
    return attempting(async () => {
      // The browser answers only this call, and the code it brings opens only with this verifier.
      const verifier = base64url(options.random(48));
      const url = authorizeUrl(provider, redirectUri, hash(verifier));
      mail = undefined;
      signingIn = true;
      try {
        const back = await options.authorize(url, redirectUri);
        if (!back) return;
        const query = new Map(
          (back.split('?')[1] ?? '')
            .split('#')[0]!
            .split('&')
            .map((pair) => pair.split('=').map(decodeURIComponent) as [string, string]),
        );
        const code = query.get('code');
        if (!code)
          throw new AccountError(
            400,
            query.get('error') === 'access_denied'
              ? 'Signing in was cancelled.'
              : 'Signing in did not work. Try again.',
          );
        await welcome(await exchangeCode(send, code, verifier));
      } finally {
        signingIn = false;
      }
    });
  }

  function signInWithApple(): Promise<void> {
    return attempting(async () => {
      if (!options.apple) throw new AccountError(400, 'Sign in with Apple works on an iPhone.');
      const nonce = base64url(options.random(32));
      mail = undefined;
      signingIn = true;
      try {
        const token = await options.apple(bytesToHex(sha256(new TextEncoder().encode(nonce))));
        if (token) await welcome(await exchangeApple(send, token, nonce));
      } finally {
        signingIn = false;
      }
    });
  }

  /** Emails a code. The same address again is a resend, which has to wait a minute. */
  async function email(typed: string): Promise<AccountStatus> {
    needEmail();
    await attempting(async () => {
      const address = emailOf(typed);
      const wait = mail?.email === address ? mail.resendAt - Date.now() : 0;
      if (wait > 0)
        throw new AccountError(429, `Wait ${Math.ceil(wait / 1000)} seconds before a new code.`);
      await sendCode(send, address);
      mail = { email: address, resendAt: Date.now() + resendMs };
    });
    return status();
  }

  async function otp(typed: string, password: string): Promise<AccountStatus> {
    needEmail();
    await attempting(async () => {
      const sent = mail;
      if (!sent) throw new AccountError(400, 'Ask for a new code.');
      const tokens = await withCode(sent.email, typed, password);
      if (mail !== sent) throw new AccountError(409, 'Signing in was cancelled.');
      await welcome(tokens);
    });
    return status();
  }

  async function password(address: string, typed: string): Promise<AccountStatus> {
    needEmail();
    await attempting(async () => welcome(await signInWithPassword(send, emailOf(address), typed)));
    return status();
  }

  /** Ends the session of this device only. The others stay signed in. */
  async function revoke(saved: Session): Promise<void> {
    if (!saved.provider) return;
    const access =
      saved.expires > Date.now() ? saved.access : (await renew(send, saved.refresh)).access;
    await signOut(send, access);
  }

  async function leave(): Promise<AccountStatus> {
    sessionGeneration++;
    changingSession++;
    let saved: Session | undefined;
    try {
      saved = await read<Session>('session');
      error = '';
      mail = undefined;
      await forgetCopy();
      await inPlanOrder(() => drop('session', 'owner', 'plan', 'billing', 'work'));
      planChecked = 0;
    } finally {
      sessionGeneration++;
      changingSession--;
    }
    if (saved) await revoke(saved).catch(() => {});
    return status();
  }

  return {
    status,
    usage,
    deviceId,
    /** For the channel that tells which devices are here. */
    async channelSession(): Promise<{ user: string; access: string; expires: number }> {
      const { user, access, expires } = await session();
      return { user, access, expires };
    },
    /** One request to the models of the plan. The answer is read by the caller as it arrives. */
    async models(body: ChatRequest, signal?: AbortSignal): Promise<Response> {
      const { access } = await session();
      return request(cloud.origin + '/api/models', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
        ...(signal ? { signal } : {}),
      });
    },
    /** Whether a bot can be sent into a meeting. Closed or without a plan there is none. */
    async meetingBot(): Promise<boolean> {
      if (!(await read('session'))) return false;
      const answer = (await call('GET', '/api/account')) as { billing?: unknown };
      return billingOf(answer.billing)?.meetingBot === true;
    },
    /** The computer takes the notes. This phone only sends the bot, sees it and takes it out. */
    async meeting(
      request:
        | { do: 'state' }
        | { do: 'leave'; id: string }
        | { do: 'start'; link: string; name: string; language: string; title: string },
    ): Promise<BotMeeting[]> {
      const answer = (await call('POST', '/api/meeting', request)) as { meetings?: unknown };
      return Array.isArray(answer.meetings) ? (answer.meetings as BotMeeting[]) : [];
    },
    /** The one row of visited places for a computer, which the service cannot open. */
    visits: (body: { step: 'put' | 'drop'; box: string; sealed?: string }) =>
      call('POST', '/api/visits', body),
    /** Starts, asks about, lets into or turns off the cloud computer of this account. */
    computer: (step: 'start' | 'status' | 'token' | 'stop', using?: boolean) =>
      call('POST', '/api/computer', {
        step,
        ...(step === 'token' ? { role: 'phone' } : {}),
        ...(using ? { using } : {}),
      }),
    /** Lets the cloud do what waits. Does nothing while the person has it off. */
    async wake(): Promise<void> {
      if ((await read<CloudWork>('work'))?.on) await call('POST', '/api/worker', { step: 'wake' });
    },
    email,
    password,
    otp,
    async step(
      step:
        | 'apple'
        | 'google'
        | 'github'
        | 'cancel'
        | 'leave'
        | 'erase'
        | 'delete'
        | 'work-on'
        | 'work-off'
        | 'refresh',
    ): Promise<AccountStatus> {
      if (step === 'apple') await signInWithApple();
      else if (step === 'google' || step === 'github') await signIn(step);
      else if (step === 'cancel') {
        mail = undefined;
        error = '';
      } else if (step === 'work-on' || step === 'work-off') await letWork(step === 'work-on');
      else if (step === 'refresh') return refresh();
      else if (step === 'leave') return leave();
      else {
        await call('DELETE', step === 'delete' ? '/api/account?everything=1' : '/api/account');
        return leave();
      }
      return status();
    },
    refresh,
    /** For the person to read. Asked for by a tap, never sent anywhere. */
    reveal: async () => (await read<string>('code')) ?? '',
    async enter(typed: string): Promise<AccountStatus> {
      const code = typed.slice(0, 100);
      const keys = await openKeys(code).catch(() => {
        throw new AccountError(400, 'This is not a sync code. Check it for a typing mistake.');
      });
      try {
        await push({ proof: keys.proof, cursor: 0, push: [] });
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
    async sync(workspace: Workspace): Promise<{
      ticket: string;
      workspace?: Workspace;
      plan: Plan;
      work?: CloudWork;
      /** Something went up that another device may want. */
      sent?: boolean;
    }> {
      const code = await read<string>('code');
      if (!code) throw new AccountError(409, 'Syncing is off.');
      try {
        const keys = await openKeys(code);
        const saved = await storage.read(stateKey);
        const before = saved === null ? freshState() : (JSON.parse(saved) as SyncState);
        const own = parseWorkspace(workspace);
        let sent = false;
        const tracked = async (request: unknown) => {
          const answered = await push(request);
          sent ||= Object.keys(answered.accepted ?? {}).length > 0;
          return answered;
        };
        // Without a list of keys the ones other devices share stay where they are, unread.
        const result = await synchronize(own, before, keys, tracked);
        if ((await read<string>('code')) !== code) throw new AccountError(409, 'Syncing is off.');
        error = '';
        const ticket = base64url(options.random(16));
        pending = { ticket, state: result.state, workspace: result.workspace };
        return {
          ticket,
          sent,
          plan: await currentPlan(),
          // Without it every sync would forget that the person lets Maxelle work in the cloud.
          ...(await read<CloudWork>('work').then((work) => (work ? { work } : {}))),
          ...(result.workspace !== own ? { workspace: result.workspace } : {}),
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
    /**
     * Brings the documents of this phone and the others together, like the step `documents` of
     * the desktop. Nothing counts as agreed until `keepDocuments` says the phone took it.
     */
    async documentPass(
      request: Pick<DocumentSyncRequest, 'deleted' | 'edited' | 'fetch' | 'answers'>,
      store: DocumentStore,
    ) {
      const code = await read<string>('code');
      if (!code) throw new AccountError(409, 'Syncing is off.');
      arrived = undefined;
      const saved = await storage.read(documentsKey);
      const before = saved ? (JSON.parse(saved) as DocumentState) : freshDocuments();
      try {
        const { state, sent, ...result } = await syncDocuments(
          before,
          await openKeys(code),
          store,
          documentTransport,
          { device: 'Phone', ...request },
        );
        if ((await read<string>('code')) !== code) throw new AccountError(409, 'Syncing is off.');
        // What went up is true already. The rest waits until the app has applied it.
        await storage.write({
          [documentsKey]: JSON.stringify({
            ...before,
            known: { ...before.known, ...sent },
            pending: state.pending,
          }),
        });
        const ticket = base64url(options.random(16));
        arrived = { ticket, state };
        return { ...result, ticket };
      } catch (reason) {
        if (reason instanceof AccountError && reason.status === 409 && (await read('code'))) {
          await forgetCopy();
          error = 'This account now uses a different sync code.';
        }
        throw reason;
      }
    },
    /** With `applied` false the phone did not take the changes, and they come again. */
    async keepDocuments(ticket: string, applied: boolean): Promise<void> {
      if (arrived?.ticket !== ticket) return;
      const { state } = arrived;
      arrived = undefined;
      if (applied) await storage.write({ [documentsKey]: JSON.stringify(state) });
    },
    /**
     * Keeps what was just read, and gives the words of the version read before this one, when
     * that was an older one.
     */
    async documentRead(
      id: string,
      n: number,
      words: string,
      /** The person wrote this version, so there is nothing to show them. */
      own = false,
    ): Promise<string | undefined> {
      const all = JSON.parse((await storage.read(readKey)) ?? '[]') as {
        id: string;
        n: number;
        words: string;
        before?: string;
      }[];
      const known = all.find((entry) => entry.id === id);
      // Opened again, the same version still says what it changed.
      const before = own ? undefined : known && known.n < n ? known.words : known?.before;
      const entry = {
        id,
        n,
        words: words.slice(0, mostWords),
        ...(before === undefined ? {} : { before }),
      };
      await storage.write({
        [readKey]: JSON.stringify(
          [entry, ...all.filter((other) => other.id !== id)].slice(0, mostRead),
        ),
      });
      return before;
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
    async register(
      token: string,
      held: string[],
      { reminders: remind = true, kinds = [] as ('answer' | 'waiting')[], quiet = false } = {},
    ): Promise<void> {
      const code = await read<string>('code');
      if (!code) return;
      const mark = hash(JSON.stringify([token, held, remind, kinds, quiet]));
      if ((await storage.read(pushKey)) === mark) return;
      const keys = await openKeys(code);
      const id = await deviceId();
      const have = await Promise.all(held.map((alert) => keys.name('alert:' + alert)));
      const want = await Promise.all(kinds.map((kind) => keys.name('notice:' + kind)));
      await call('POST', '/api/devices', {
        proof: keys.proof,
        id,
        token,
        have,
        want,
        ...(remind ? {} : { reminders: false }),
        // Wakes the app without a sound when a computer has news.
        ...(quiet ? { quiet: true } : {}),
      });
      await storage.write({ [pushKey]: mark });
    },
    /** The name a Live Activity has at the service, which cannot read what it stands for. */
    async activityName(ref: string): Promise<string | undefined> {
      const code = await read<string>('code');
      return code ? (await openKeys(code)).name('activity:' + ref) : undefined;
    },
    /** Tells the service where to push Live Activities, or to stop. */
    async activity(
      step: Record<string, unknown>,
    ): Promise<{ activity?: string | null } | undefined> {
      const code = await read<string>('code');
      if (!code) return undefined;
      const id = await deviceId();
      const { proof } = await openKeys(code);
      return (await call('POST', '/api/activities', { ...step, proof, device: id })) as {
        activity?: string | null;
      };
    },
    /** What a push was about, which only this phone can read. */
    async readPush(id: string, sealed: string): Promise<{ kind: string; recordId: string }> {
      const code = await read<string>('code');
      if (!code) throw new AccountError(409, 'Syncing is off.');
      const { kind, recordId } = (await (await openKeys(code)).open(id, sealed)) as Record<
        string,
        unknown
      >;
      return { kind: String(kind), recordId: String(recordId) };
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
      await planWork(workspace).catch(() => {});
    },
  };
}
export type Account = ReturnType<typeof createAccount>;

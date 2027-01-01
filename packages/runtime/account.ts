import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { hostname, platform } from 'node:os';
import {
  claimAutomations,
  nextRunOn,
  parseWorkspace,
  reminders,
  type Device,
  type Workspace,
} from '../core/index.js';
import {
  authorizeUrl,
  createCodeSignIn,
  emailOf,
  exchangeCode,
  providers,
  renew,
  resendMs,
  sendCode,
  signInWithPassword,
  signOut,
  SignInError,
  type Send,
  type Tokens,
} from '../sync/auth.js';
import { openChannel, type Channel } from '../sync/channel.js';
import { cloud, emailSignIn } from '../sync/cloud.js';
import {
  freshState,
  synchronize,
  type SyncAnswer,
  type SyncState,
  type Vault as ApiKeys,
} from '../sync/engine.js';
import { freshDocuments, syncDocuments, type DocumentState } from '../sync/documents.js';
import {
  billingOf,
  cloudWorkOf,
  paymentHosts,
  planOf,
  type Billing,
  type CloudWork,
  type Plan,
} from '../sync/plan.js';
import { sendParcel } from '../sync/parcel.js';
import { envelopeKeys, openEnvelope, type EnvelopeKeys } from '../sync/envelope.js';
import { hookLimits, type HookDelivery, type HookMail } from '../sync/hooks.js';
import { createCode, openKeys } from '../sync/seal.js';
import { openMeetings } from './meeting.js';
import { limits } from '../sync/service.js';
import { isObject, type JsonObject } from '../integrations/contracts.js';
import { ApiError } from '../integrations/errors.js';
import { openInBrowser } from '../integrations/sign-in.js';
import type { AccountParts, PersonalAccount } from '../integrations/server.js';
import {
  clearDownloads,
  documentStore,
  documentTransport,
  syncedDocuments,
  removeUnkept,
  namedIds,
} from './documents.js';

export interface AccountOptions extends AccountParts {
  openPage?: (url: URL) => void;
  request?: typeof fetch;
  emailSignIn?: boolean;
  /** This is Maxelle in the cloud. It is told who it works for and signs nobody in. */
  worker?: boolean;
  /** Connects the channel that tells which devices are here. */
  socket?: (url: string) => WebSocket;
  /** A sealed parcel of a phone that watches this computer. */
  live?: (parcel: unknown) => void;
  /** How long a question about other devices is held. */
  lookMs?: number;
}
/** `code` means another device already synced and this one needs its code. */
export interface AccountState {
  state: 'off' | 'signing-in' | 'code' | 'on';
  label: string;
  error: string;
  /** Whether API keys are part of the encrypted copy. */
  keys: boolean;
  plan: Plan;
  billing?: Billing;
  /** Set while the code from an email is awaited. */
  mail?: { email: string; resendAt: number };
  /** Whether Maxelle may work in the cloud. Missing while the service does not offer it. */
  work?: CloudWork;
  /** Set in the cloud itself. */
  worker?: true;
  /** Tells which computer runs a synced automation. Stays the same after signing out. */
  device?: Device;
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

const attemptMs = 10 * 60_000;
const early = 60_000;
const offline = 'Maxelle could not reach the sync service. It tries again later.';

/** After a payment page was opened the plan can change at any moment. */
const payingMs = 30 * 60_000;

/** Only a payment page of Stripe is ever opened in the browser. */
function paymentPage(value: unknown): URL | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      (paymentHosts as readonly string[]).includes(url.hostname)
      ? url
      : undefined;
  } catch {
    return undefined;
  }
}

/** The host adds the keys from the credential store. Nothing means there is none yet. */
function heldKeys(value: unknown): ApiKeys | undefined {
  if (!isObject(value)) return undefined;
  return {
    names: Object.keys(value),
    values: Object.fromEntries(
      Object.entries(value).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    ),
  };
}

/** What to do when this computer has no place to keep the sign-in. */
function storeMessage(): string {
  const needed = 'Syncing needs the credential store of this computer.';
  if (platform() === 'linux')
    return `${needed} Install and unlock GNOME Keyring or KWallet, then quit Maxelle and open it again. https://github.com/WebEferen/maxelle/blob/main/docs/linux.md`;
  if (platform() === 'darwin')
    return `${needed} Unlock Keychain, then fully quit Maxelle and open it again.`;
  if (platform() === 'win32')
    return `${needed} Unlock Credential Manager, then fully quit Maxelle and open it again.`;
  return `${needed} Unlock it, then quit Maxelle and open it again.`;
}

/** A refusal of the sign-in service is not a refusal of the local runtime. */
function asApiError(reason: unknown): never {
  if (!(reason instanceof SignInError)) throw reason;
  throw new ApiError(reason.status === 401 ? 400 : reason.status, reason.message);
}

/** The person's own Maxelle account. Optional, and the only thing here that talks to maxelle.ai. */
export function createAccount({
  vault,
  durable,
  callback,
  files,
  hooks,
  openPage = openInBrowser,
  request = fetch,
  emailSignIn: offersEmail = emailSignIn,
  worker = false,
  socket,
  live,
  lookMs = 25_000,
  forgot,
}: AccountOptions): Omit<PersonalAccount, 'status'> & {
  status(): AccountState;
  /** The cloud computer of this account on the service. */
  computer(body: JsonObject, ms?: number): Promise<unknown>;
  /** Asks the models on our account. The answer streams. */
  models(body: object, signal: AbortSignal): Promise<Response>;
  /** Minutes and tokens of a call with the cloud voice. */
  voice(body: object): Promise<unknown>;
  /** The id of this computer, and the way to the phone that watches it. */
  here(): string | undefined;
  live(parcel: object): void;
  /** Tells the other devices that this one is leaving. */
  close(): void;
} {
  /** Changes whenever the session begins or ends, so late answers of an earlier one are dropped. */
  let sessionGeneration = 0;
  let attempt: { state: string; verifier: string; ends: number } | undefined;
  let error = '';
  let renewal: Promise<Session> | undefined;
  let mail: { email: string; resendAt: number } | undefined;
  let running = false;
  /** The window stops asking once it hears anything other than `signing-in`. */
  let finishing = false;
  let pending: { ticket: string; state: SyncState; workspace: Workspace } | undefined;
  let moving = false;
  let arrived: { ticket: string; state: DocumentState } | undefined;

  const read = <T>(name: string): T | undefined => {
    const value = vault.get('account:' + name, cloud.origin);
    return value === undefined ? undefined : (JSON.parse(value) as T);
  };
  const write = (name: string, value: unknown) =>
    vault.set('account:' + name, cloud.origin, JSON.stringify(value));
  const drop = (...names: string[]) => {
    for (const name of names) vault.delete('account:' + name);
  };
  let channel: Channel | undefined;
  let heard = false;
  let answer: (() => void) | undefined;
  const hangUp = () => {
    channel?.close();
    channel = undefined;
    answer?.();
  };
  const forgetCopy = () => {
    hangUp();
    pending = undefined;
    arrived = undefined;
    drop('code', 'state', 'alerts', 'documents');
    forgot?.();
  };

  const send: Send = (url, init, ms) => request(url, { ...init, signal: AbortSignal.timeout(ms) });
  const withCode = createCodeSignIn(send);

  function keepTokens(tokens: Tokens, before?: Session): Session {
    const session: Session = {
      user: tokens.user || (before?.user ?? ''),
      label: tokens.email || (before?.label ?? ''),
      access: tokens.access,
      refresh: tokens.refresh,
      expires: Date.now() + tokens.lasts * 1000,
      provider: 'supabase',
    };
    write('session', session);
    return session;
  }

  /** A refresh token works once, so callers share one renewal. */
  async function session(): Promise<Session> {
    const saved = read<Session>('session');
    if (!saved) throw new ApiError(401, 'Sign in to sync.');
    if (saved.provider && saved.expires - early > Date.now()) return saved;
    if (worker) throw new ApiError(401, 'The work in the cloud is over.');
    const mine = () => read<Session>('session')?.refresh === saved.refresh;
    const next = async (): Promise<() => Session> => {
      if (!saved.provider) throw new ApiError(401, 'Sign in again to keep syncing.');
      const tokens = await renew(send, saved.refresh).catch((reason: unknown) => {
        const over = reason instanceof SignInError && reason.status === 401;
        throw over ? new ApiError(401, reason.message) : new ApiError(503, offline);
      });
      return () => keepTokens(tokens, saved);
    };
    renewal ??= next()
      .then((keep) => {
        if (!mine()) throw new ApiError(401, 'Sign in to sync.');
        return keep();
      })
      .catch((reason: unknown) => {
        if (reason instanceof ApiError && reason.status === 401 && mine()) {
          sessionGeneration++;
          drop('session');
          forgot?.();
          error = reason.message;
        }
        throw reason;
      })
      .finally(() => {
        renewal = undefined;
      });
    return renewal;
  }

  /** Holds the channel of the account while the person is signed in and syncing is on. */
  function listen(): void {
    const here = device();
    if (channel || worker || !here || !read('code') || !read<Session>('session')?.user) return;
    channel = openChannel({
      here: { device: here.id, kind: 'computer' },
      session: () =>
        session().catch((reason: unknown) => {
          if (reason instanceof ApiError && reason.status === 401) hangUp();
          throw reason;
        }),
      look: () => {
        heard = true;
        answer?.();
      },
      ...(live ? { live } : {}),
      ...(socket ? { socket } : {}),
    });
  }

  async function call(method: string, path: string, body?: unknown, ms = 40_000): Promise<unknown> {
    const generation = sessionGeneration;
    const { access } = await session();
    let response: Response;
    let answer: unknown;
    try {
      response = await request(cloud.origin + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + access,
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(ms),
      });
      answer = await response.json();
    } catch {
      throw new ApiError(503, offline);
    }
    if (response.ok) return answer;
    // The first sync makes the copy, so before it there is none that could have been deleted.
    if (response.status === 410 && !read('state'))
      throw new ApiError(503, 'The first sync has to finish before this.');
    if (response.status === 410) {
      const deleted = 'The synced copy was deleted. Everything on this device is still here.';
      if (generation === sessionGeneration) {
        sessionGeneration++;
        forgetCopy();
        drop('session', 'plan', 'billing');
        error = deleted;
      }
      throw new ApiError(410, deleted);
    }
    const said = isObject(answer) && typeof answer.error === 'string' ? answer.error : offline;
    throw new ApiError(response.status, said.slice(0, 200));
  }
  const push = (body: unknown) => call('POST', '/api/sync', body) as Promise<SyncAnswer>;

  async function models(body: object, signal: AbortSignal): Promise<Response> {
    const { access } = await session();
    const response = await request(cloud.origin + '/api/models', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + access, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal,
    });
    // Credits were used or ran out, so the next sync reads them again.
    planChecked = 0;
    return response;
  }

  function device(): Device | undefined {
    if (!durable) return undefined;
    const named = read<Device>('worker');
    if (named) return named;
    let id = read<string>('device');
    if (!id) write('device', (id = randomUUID()));
    const name = hostname()
      .replace(/\.(local|lan|home)$/i, '')
      .replaceAll('-', ' ')
      .trim()
      .slice(0, 80);
    return { id, name: name || 'Computer' };
  }

  function billing(): { billing?: Billing } {
    const held = billingOf(read('billing'));
    return held ? { billing: held } : {};
  }

  function work(): { work?: CloudWork } {
    const held = read<CloudWork>('work');
    return held ? { work: held } : {};
  }

  let toldDue: string | undefined;
  /** The cloud sleeps until then, so it has to know when the person changed something. */
  async function planWork(workspace: Workspace) {
    const held = read<CloudWork>('work');
    if (!held?.on || !held.device) return;
    const due = nextRunOn(workspace, held.device.id) ?? '';
    if (due === toldDue) return;
    await call('POST', '/api/worker', { step: 'due', due });
    toldDue = due;
  }

  /** The code goes along only when the person turns it on. The service seals it. */
  let workSequence = 0;
  let changingWork = 0;
  async function letWork(on: boolean) {
    const generation = sessionGeneration;
    const code = read<string>('code');
    if (on && !code) throw new ApiError(409, 'Syncing is off.');
    const { timeZone: zone } = new Intl.DateTimeFormat().resolvedOptions();
    workSequence++;
    changingWork++;
    try {
      const answer = await call(
        'POST',
        '/api/worker',
        on ? { step: 'on', code, zone } : { step: 'off' },
        90_000,
      );
      if (generation === sessionGeneration) {
        write('work', cloudWorkOf(answer) ?? { on });
        toldDue = undefined;
      }
      return status();
    } finally {
      changingWork--;
      workSequence++;
    }
  }

  function status(): AccountState {
    const here = device();
    const saved = read<Session>('session');
    if (attempt && attempt.ends < Date.now()) attempt = undefined;
    return {
      state: attempt || finishing ? 'signing-in' : !saved ? 'off' : read('code') ? 'on' : 'code',
      label: saved?.label ?? '',
      error,
      keys: read('keys') !== false,
      // What is kept belongs to the account, so it says nothing while nobody is signed in.
      plan: saved ? planOf(read('plan')) : 'basic',
      ...(saved ? { ...billing(), ...work() } : {}),
      ...(worker ? { worker: true as const } : {}),
      ...(mail && !saved ? { mail } : {}),
      ...(here ? { device: here } : {}),
    };
  }

  /** Looked up at most once an hour, except while someone is paying. Without an answer it stays. */
  let planChecked = 0;
  let payingUntil = 0;
  interface PlanLookup {
    generation: number;
    sequence: number;
    forced: boolean;
    pending: boolean;
    promise: Promise<void>;
  }
  let planSequence = 0;
  let appliedPlan = 0;
  let latestPlan: PlanLookup | undefined;

  function lookupPlan(forced: boolean): PlanLookup {
    const generation = sessionGeneration;
    const sequence = ++planSequence;
    const workAt = workSequence;
    const workChanging = changingWork > 0;
    planChecked = Date.now();
    const lookup: PlanLookup = {
      generation,
      sequence,
      forced,
      pending: true,
      promise: Promise.resolve(),
    };
    latestPlan = lookup;
    lookup.promise = (async () => {
      try {
        const answer = await call('GET', '/api/account').catch(() => undefined);
        // Neither an earlier session nor an earlier request writes over what is known now.
        if (generation !== sessionGeneration || sequence <= appliedPlan || !isObject(answer))
          return;
        appliedPlan = sequence;
        if (answer.plan !== undefined) write('plan', planOf(answer.plan));
        if (answer.billing !== undefined) write('billing', answer.billing);
        if (!workChanging && workAt === workSequence) {
          const works = cloudWorkOf(answer.work);
          if (works) write('work', works);
          else drop('work');
        }
      } finally {
        lookup.pending = false;
      }
    })();
    return lookup;
  }

  async function plan(force = false): Promise<Plan> {
    const generation = sessionGeneration;
    const active =
      latestPlan?.pending && latestPlan.generation === generation ? latestPlan : undefined;
    if (active && (!force || active.forced)) {
      await active.promise;
    } else if (force || Date.now() < payingUntil || Date.now() - planChecked > 60 * 60_000) {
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
    return planOf(read('plan'));
  }

  /** The person asked, so the hour of caching gives way and the service is asked now. */
  async function refresh(): Promise<AccountState> {
    if (read<Session>('session')) await plan(true);
    return status();
  }

  /**
   * Whose copy this device holds is told by the id of the account, which stays the same when the
   * way of signing in changes.
   */
  async function welcome(tokens: Tokens): Promise<void> {
    sessionGeneration++;
    try {
      const next = keepTokens(tokens);
      const answer = (await call('GET', '/api/account')) as {
        exists: boolean;
        id?: string;
        plan?: unknown;
      };
      const owner = answer.id ?? next.user;
      // A code and a history of another person must not touch this one's copy.
      if (read<string>('owner') !== owner) {
        forgetCopy();
        drop('plan', 'billing', 'work');
      }
      write('owner', owner);
      // Without the code nothing syncs, and what the account has is shown all the same.
      if (answer.plan !== undefined) write('plan', planOf(answer.plan));
      // Without a copy on the service this is the first device, so it makes the code.
      if (!read('code') && !answer.exists) {
        forgetCopy();
        write('code', await createCode());
      }
      mail = undefined;
      error = '';
      planChecked = 0;
      // Lookups begun while signing in must not write over the plan of the new session.
      appliedPlan = planSequence;
    } catch (reason) {
      sessionGeneration++;
      drop('session');
      error = 'Signing in did not work. Try again.';
      throw reason instanceof ApiError ? new ApiError(reason.status, error) : reason;
    }
  }

  function needStore(): void {
    if (!durable) throw new ApiError(503, storeMessage());
  }

  function needEmail(): void {
    if (!offersEmail) throw new ApiError(404, 'Unknown local endpoint.');
    needStore();
  }

  /** Tells the service when to wake the phone. What the reminder says is sealed. */
  async function planAlerts(workspace: Workspace): Promise<void> {
    const now = new Date().toISOString();
    const next = reminders(workspace)
      .filter(({ at }) => at > now)
      .sort((a, b) => a.at.localeCompare(b.at))
      .slice(0, limits.alerts);
    const mark = createHash('sha256').update(JSON.stringify(next)).digest('base64url');
    const code = read<string>('code');
    if (!code || read('alerts') === mark) return;
    const keys = await openKeys(code);
    const alerts = await Promise.all(
      next.map(async ({ id, kind, recordId, title, at }) => {
        const name = await keys.name('alert:' + id);
        return { id: name, due: at, sealed: await keys.seal(name, { kind, recordId, title, at }) };
      }),
    );
    await call('POST', '/api/alerts', { proof: keys.proof, alerts });
    write('alerts', mark);
  }

  /** Hard to guess, and nobody can tell from it whose computer it is. */
  function boxOf(secret: JsonWebKey, id: string, mark: string): string {
    return createHash('sha256')
      .update(['maxelle/hook', secret.d, id, mark].join('\n'))
      .digest('base64url');
  }

  let boxed = '';
  /** Takes what other services left, and says which addresses this computer has. */
  async function tendHooks(): Promise<void> {
    const code = read<string>('code');
    const here = device();
    const wanted = hooks.list().slice(0, hookLimits.boxes);
    // Nothing to ask for, and the service already knows.
    if (!code || !here || (!wanted.length && !read('hooks'))) return;
    const { proof } = await openKeys(code);
    let mine = read<EnvelopeKeys>('hooks');
    if (!mine) write('hooks', (mine = await envelopeKeys()));
    const { secret, open } = mine;
    const boxes = new Map(wanted.map(({ id, mark }) => [boxOf(secret, id, mark), id]));
    let got: string[] = [];
    // Each round confirms the one before, so a crash in between brings the same events again.
    for (let round = 0; round < 5; round++) {
      const { mail } = (await call('POST', '/api/hooks', {
        proof,
        device: here.id,
        open,
        boxes: [...boxes.keys()],
        got,
      })) as { mail: HookMail[] };
      boxed = [...boxes.keys()].join();
      if (!mail.length) break;
      got = [];
      for (const { id, box, sealed } of mail) {
        const hook = boxes.get(box);
        const delivery = await openEnvelope(secret, box, sealed).catch(() => undefined);
        try {
          if (hook && delivery) {
            const { headers, body } = delivery as HookDelivery;
            await hooks.receive(hook, headers, Buffer.from(body, 'base64url'));
          }
        } catch (reason) {
          // A wrong signature stays wrong. Anything else is tried again.
          if (!(reason instanceof ApiError)) continue;
        }
        got.push(id);
      }
      if (!got.length) break;
    }
    if (!wanted.length) drop('hooks');
  }

  async function pay(body: object) {
    const answer = await call('POST', '/api/billing', body);
    const url = paymentPage(isObject(answer) ? answer.url : undefined);
    if (!url) throw new ApiError(502, 'The payment page was not safe to open.');
    openPage(url);
    payingUntil = Date.now() + payingMs;
    return status();
  }

  const steps: Record<string, (body: JsonObject) => unknown> = {
    'sign-in'(body) {
      needStore();
      const provider = providers.find((name) => name === body.provider);
      if (!provider) throw new ApiError(400, 'Choose Google or GitHub.');
      const verifier = randomBytes(48).toString('base64url');
      const state = randomBytes(24).toString('base64url');
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      openPage(new URL(authorizeUrl(provider, callback() + '?state=' + state, challenge)));
      attempt = { state, verifier, ends: Date.now() + attemptMs };
      mail = undefined;
      error = '';
      return status();
    },
    async email(body) {
      needEmail();
      try {
        const email = emailOf(body.email);
        const wait = mail?.email === email ? mail.resendAt - Date.now() : 0;
        if (wait > 0)
          throw new ApiError(429, `Wait ${Math.ceil(wait / 1000)} seconds before a new code.`);
        await sendCode(send, email);
        attempt = undefined;
        mail = { email, resendAt: Date.now() + resendMs };
        error = '';
        return status();
      } catch (reason) {
        return asApiError(reason);
      }
    },
    async otp(body) {
      needEmail();
      const sent = mail;
      if (!sent) throw new ApiError(400, 'Ask for a new code.');
      try {
        const tokens = await withCode(sent.email, body.code, body.password);
        if (mail !== sent) throw new ApiError(409, 'Signing in was cancelled.');
        await welcome(tokens);
        return status();
      } catch (reason) {
        return asApiError(reason);
      }
    },
    async password(body) {
      needEmail();
      try {
        const tokens = await signInWithPassword(send, emailOf(body.email), body.password);
        attempt = undefined;
        await welcome(tokens);
        return status();
      } catch (reason) {
        return asApiError(reason);
      }
    },
    cancel() {
      attempt = undefined;
      mail = undefined;
      return status();
    },
    /** For the person to write down. Asked for by a click, never sent anywhere. */
    reveal: () => ({ code: read<string>('code') ?? '' }),
    async code(body) {
      const code = String(body.code ?? '').slice(0, 100);
      const keys = await openKeys(code).catch(() => {
        throw new ApiError(400, 'This is not a sync code. Check it for a typing mistake.');
      });
      try {
        await push({ proof: keys.proof, cursor: 0, push: [] });
      } catch (reason) {
        if (reason instanceof ApiError && reason.status === 409)
          throw new ApiError(400, 'This code belongs to a different account.');
        throw reason;
      }
      forgetCopy();
      write('code', code);
      error = '';
      return status();
    },
    async look() {
      listen();
      answer?.();
      if (!heard)
        await new Promise<void>((done) => {
          const late = setTimeout(done, lookMs);
          answer = () => {
            clearTimeout(late);
            done();
          };
        });
      answer = undefined;
      const look = heard;
      heard = false;
      return { look };
    },
    async sync(body) {
      const code = read<string>('code');
      if (!code) throw new ApiError(409, 'Syncing is off.');
      if (running) throw new ApiError(429, 'Syncing is already running.');
      running = true;
      let sent = false;
      const tracked = async (request: unknown) => {
        const answered = await push(request);
        sent ||= Object.keys(answered.accepted ?? {}).length > 0;
        return answered;
      };
      try {
        const workspace = parseWorkspace(body.workspace);
        const keys = await openKeys(code);
        const before = read<SyncState>('state') ?? freshState();
        const held = read('keys') === false ? undefined : heldKeys(body.apiKeys);
        const here = device();
        // The cloud runs only what the person moved there.
        const cloudGone = !read<CloudWork>('work')?.on || read('plan') === 'basic';
        const claim = (next: Workspace) =>
          here && !worker ? claimAutomations(next, here, cloudGone) : next;
        let result = await synchronize(claim(workspace), before, keys, tracked, held);
        const claimed = claim(result.workspace);
        // One made on the phone just arrived, and the other devices should know who runs it.
        if (claimed !== result.workspace)
          result = await synchronize(
            claimed,
            result.state,
            keys,
            tracked,
            held && { names: held.names, values: result.vault },
          );
        if (read<string>('code') !== code) throw new ApiError(409, 'Syncing is off.');
        error = '';
        const ticket = randomUUID();
        pending = { ticket, state: result.state, workspace: result.workspace };
        const changed = result.workspace !== workspace;
        const newKeys =
          held?.names.filter((name) => held.values[name] !== result.vault[name]) ?? [];
        return {
          ticket,
          changed,
          plan: await plan(),
          ...billing(),
          ...work(),
          ...(changed ? { workspace: result.workspace } : {}),
          ...(newKeys.length
            ? {
                apiKeys: Object.fromEntries(
                  newKeys.map((name) => [name, result.vault[name] ?? null]),
                ),
              }
            : {}),
        };
      } catch (reason) {
        if (reason instanceof ApiError) {
          if (reason.status === 409 && read('code')) {
            forgetCopy();
            error = 'This account now uses a different sync code.';
          }
          throw reason;
        }
        throw new ApiError(500, 'The synced data could not be combined. Nothing was changed.');
      } finally {
        running = false;
        if (sent) channel?.look();
      }
    },
    /** Tells the phones that asked for this kind of news. What it is about is sealed. */
    async notify(body) {
      const code = read<string>('code');
      const { id, kind, roomId } = body;
      const valid = (value: unknown): value is string =>
        typeof value === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(value);
      if (!code || !valid(id) || !valid(roomId) || (kind !== 'answer' && kind !== 'waiting'))
        throw new ApiError(400, 'This request is not valid.');
      const keys = await openKeys(code);
      const name = await keys.name('notice:' + id);
      await call('POST', '/api/notify', {
        proof: keys.proof,
        id: name,
        topic: await keys.name('notice:' + kind),
        sealed: await keys.seal(name, { kind, recordId: roomId }),
      });
      return { ok: true };
    },
    /**
     * Keeps the lock screen of the phones right. Only counts, times and a picture's name go out,
     * and what the work is about is a name the service cannot read.
     */
    async activity(body) {
      const code = read<string>('code');
      const { ref, event, state, begin } = body;
      if (
        !code ||
        typeof ref !== 'string' ||
        !/^(work|next:event|next:task):[a-zA-Z0-9._-]{1,128}$/.test(ref) ||
        (event !== 'update' && event !== 'end')
      )
        throw new ApiError(400, 'This request is not valid.');
      const keys = await openKeys(code);
      const { phase, done, total, since, shape } = isObject(state) ? state : ({} as JsonObject);
      return await call('POST', '/api/activities', {
        step: 'push',
        proof: keys.proof,
        activity: await keys.name('activity:' + ref),
        event,
        ...(isObject(state) ? { state: { phase, done, total, since, shape } } : {}),
        ...(begin === true ? { begin: true } : {}),
        ...(ref.startsWith('next:') ? { next: true } : {}),
      });
    },
    /**
     * The workspace is saved, so this is what both sides agree on. Remembering it earlier would
     * make records that never reached the workspace look deleted.
     */
    async keep(body) {
      if (pending && pending.ticket === body.ticket) {
        const { state, workspace } = pending;
        write('state', state);
        pending = undefined;
        if (worker) return { ok: true };
        // The data is safe already. Reminders for the phone go again with the next change.
        await planAlerts(workspace).catch(() => {});
        await tendHooks().catch(() => {});
        await planWork(workspace).catch(() => {});
      }
      return { ok: true };
    },
    /** Brings the documents of this computer and the others together. */
    async documents(body) {
      const code = read<string>('code');
      if (!code || !files) throw new ApiError(409, 'Syncing is off.');
      if (moving) throw new ApiError(429, 'Documents are already syncing.');
      if (!Array.isArray(body.holds)) throw new ApiError(400, 'The documents could not be read.');
      moving = true;
      try {
        const listed = syncedDocuments(body.documents);
        const holds = new Set([
          ...namedIds(body.holds, 100_000),
          ...listed.map(({ file }) => file.id),
        ]);
        // An answer not kept by now never will be.
        arrived = undefined;
        await removeUnkept(files, read<string[]>('arriving') ?? [], holds);
        drop('arriving');
        const made: string[] = [];
        const { store, changes, clean } = documentStore(files, listed, (id) => {
          made.push(id);
          write('arriving', made);
        });
        const answers = isObject(body.answers) ? body.answers : {};
        const named = {
          deleted: namedIds(body.deleted),
          edited: namedIds(body.edited),
          fetch: namedIds(body.fetch),
          answers: { remove: namedIds(answers.remove), keep: namedIds(answers.keep) },
        };
        await clearDownloads(files).catch(() => {});
        const before = read<DocumentState>('documents') ?? freshDocuments();
        const post = (input: object) => call('POST', '/api/documents', input);
        const { state, sent, ...result } = await syncDocuments(
          before,
          await openKeys(code),
          store,
          documentTransport(post, request),
          { device: device()?.name ?? 'Computer', ...named },
        ).finally(clean);
        if (read<string>('code') !== code) throw new ApiError(409, 'Syncing is off.');
        // What went up is true already. The rest waits until the app has applied it.
        write('documents', {
          ...before,
          known: { ...before.known, ...sent },
          pending: state.pending,
        });
        const ticket = randomUUID();
        arrived = { ticket, state };
        return { ...result, ticket, changes };
      } catch (reason) {
        if (reason instanceof ApiError && reason.status === 409 && read('code')) {
          forgetCopy();
          error = 'This account now uses a different sync code.';
        }
        throw reason;
      } finally {
        moving = false;
      }
    },
    /** With `applied` false the app did not take the changes, and they come again. */
    async 'documents-keep'(body) {
      if (arrived && arrived.ticket === body.ticket) {
        const { state } = arrived;
        arrived = undefined;
        if (body.applied !== false) write('documents', state);
        else if (files) await removeUnkept(files, read<string[]>('arriving') ?? [], new Set());
        drop('arriving');
      }
      return { ok: true };
    },
    /** Leaves one file for the phone, sealed, so the service cannot read it. */
    async file(body) {
      const code = read<string>('code');
      if (!code || !files) throw new ApiError(409, 'Syncing is off.');
      const id = String(body.id ?? '');
      const { data } = (await files.read(id)) as { data: string };
      const post = (request: object) => call('POST', '/api/files', request);
      return { parts: await sendParcel(await openKeys(code), post, id, data) };
    },
    checkout(body) {
      if (body.plan !== 'premium' && body.plan !== 'ultimate')
        throw new ApiError(400, 'Choose a plan.');
      return pay({ step: 'checkout', plan: body.plan });
    },
    credits: () => pay({ step: 'credits' }),
    minutes: () => pay({ step: 'minutes' }),
    /** The bot in meetings. Its lines arrive sealed for a key that stays on this computer. */
    async meeting(body) {
      needStore();
      const step = body.do;
      if (step !== 'state' && step !== 'start' && step !== 'leave')
        throw new ApiError(400, 'This request is not valid.');
      let keys = read<EnvelopeKeys>('meeting');
      if (!keys) write('meeting', (keys = await envelopeKeys()));
      const { link, name, language, title, id, got } = body;
      const answer = await call('POST', '/api/meeting', {
        do: step,
        open: keys.open,
        device: device()!.id,
        ...(step === 'start' ? { link, name, language, title } : {}),
        ...(step === 'leave' ? { id } : {}),
        ...(step === 'state' && got ? { got } : {}),
      });
      // Minutes are held or used, so the next sync reads them again.
      if (step !== 'state') planChecked = 0;
      return openMeetings(keys.secret, answer);
    },
    'work-on': () => letWork(true),
    'work-off': () => letWork(false),
    refresh,
    portal: () => pay({ step: 'portal' }),
    'keys-on'() {
      drop('keys');
      return status();
    },
    'keys-off'() {
      write('keys', false);
      return status();
    },
    async leave() {
      sessionGeneration++;
      const saved = read<Session>('session');
      attempt = undefined;
      mail = undefined;
      error = '';
      forgetCopy();
      planChecked = 0;
      boxed = '';
      payingUntil = 0;
      drop('session', 'owner', 'plan', 'billing', 'work', 'hooks', 'meeting');
      if (saved) await revoke(saved).catch(() => {});
      return status();
    },
    async erase() {
      const lost = !read('code');
      await call('DELETE', '/api/account');
      if (!lost) return steps.leave!({});
      // Nobody has the code of the copy that is gone, so this device starts the next one.
      sessionGeneration++;
      forgetCopy();
      error = '';
      planChecked = 0;
      write('code', await createCode());
      return status();
    },
    async delete() {
      await call('DELETE', '/api/account?everything=1');
      return steps.leave!({});
    },
  };

  if (worker)
    steps.begin = (body) => {
      const { code, token, device: named, hours } = body;
      if (read('code') || typeof code !== 'string' || typeof token !== 'string' || !isObject(named))
        throw new ApiError(400, 'This request is not valid.');
      const until = Date.now() + Number(hours) * 60 * 60_000;
      sessionGeneration++;
      write('worker', { id: String(named.id), name: String(named.name) });
      write('session', {
        user: '',
        label: '',
        access: token,
        refresh: '',
        expires: until,
        provider: 'supabase',
      } satisfies Session);
      write('code', code);
      return status();
    };

  /** Ends the session of this device only. The others stay signed in. */
  async function revoke(saved: Session): Promise<void> {
    if (!saved.provider) return;
    const access =
      saved.expires > Date.now() ? saved.access : (await renew(send, saved.refresh)).access;
    await signOut(send, access);
  }

  return {
    status,
    close: hangUp,
    here: () => device()?.id,
    live: (parcel) => void channel?.live(parcel),
    tendHooks: () => tendHooks().catch(() => {}),
    hookAddress(id, mark) {
      const mine = read('code') ? read<EnvelopeKeys>('hooks') : undefined;
      const box = mine && boxOf(mine.secret, id, mark);
      // Before the service knows the address, a delivery there would be lost.
      return box && boxed.includes(box) ? `${cloud.origin}/hooks/${box}` : undefined;
    },
    shared: {
      worker,
      works: () => (worker ? true : read<Session>('session') && read<CloudWork>('work')?.on),
      async keys() {
        const code = read<string>('code');
        const here = device();
        return code && here ? { keys: await openKeys(code), device: here.id } : undefined;
      },
      ask: (body) => call('POST', '/api/connections', body),
    },
    computer: (body, ms) => call('POST', '/api/computer', body, ms),
    ...(worker
      ? {}
      : {
          visits: {
            computer: () => (status().state === 'on' ? device()?.id : undefined),
            ask: (body: object) => call('POST', '/api/visits', body),
          },
        }),
    models,
    async voice(body) {
      const answer = await call('POST', '/api/voice', body);
      // Minutes were used, so the next sync reads them again.
      planChecked = 0;
      return answer;
    },
    async act(step: string, body: JsonObject): Promise<unknown> {
      if (!Object.hasOwn(steps, step)) throw new ApiError(404, 'Unknown local endpoint.');
      return steps[step]!(body);
    },
    async finish(query: URLSearchParams): Promise<boolean> {
      const mine = attempt;
      if (!mine || query.get('state') !== mine.state) return false;
      attempt = undefined;
      if (mine.ends < Date.now())
        throw new ApiError(400, 'This sign-in is no longer waiting. Start again in Maxelle.');
      const code = query.get('code');
      if (!code) {
        error =
          query.get('error') === 'access_denied'
            ? 'Signing in was cancelled.'
            : 'Signing in did not work. Try again.';
        throw new ApiError(400, error);
      }
      finishing = true;
      try {
        await welcome(await exchangeCode(send, code, mine.verifier));
      } catch (reason) {
        error = 'Signing in did not work. Try again.';
        throw reason instanceof SignInError ? new ApiError(400, error) : reason;
      } finally {
        finishing = false;
      }
      return true;
    },
  };
}

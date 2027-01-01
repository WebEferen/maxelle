import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import {
  addTask,
  moveAutomation,
  saveAutomation,
  createWorkspace,
  type Workspace,
} from '../core/index.js';
import { cloud } from '../sync/cloud.js';
import {
  accountExists,
  removeAccount,
  ServiceError,
  type Push,
  synchronizeAccount,
  saveDevice,
  sendNotice,
  type Sql,
} from '../sync/service.js';
import { hookLimits, leaveHook, tendHooks } from '../sync/hooks.js';
import { ApiError } from '../integrations/errors.js';
import { envelopeKeys } from '../sync/envelope.js';
import { openKeys } from '../sync/seal.js';
import { fakeRealtime, socketServer } from '../sync/realtime-testing.js';
import { fakeAuth, schema } from '../sync/testing.js';
import { createAccount, type AccountOptions } from './account.js';
import { visits } from '../../apps/landing/server/visits.ts';
import type { Vault } from '../integrations/vault.js';

/** Supabase Auth and maxelle.ai as one stand-in. */
async function world() {
  const db = new PGlite();
  await db.exec(schema);
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  const auth = fakeAuth();
  const seen: string[] = [];
  let plan: unknown;
  let billing: unknown;
  let page = 'https://checkout.stripe.com/c/1';
  const bought: unknown[] = [];
  const rung: Push[] = [];
  const pushed: string[] = [];
  const works = { offered: false, on: false, asked: [] as Record<string, unknown>[] };
  const workDevice = { id: 'cloud-1', name: 'Maxelle in the cloud' };
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    seen.push(url.pathname);
    const answered = auth.handle(url.href, init);
    if (answered) return answered;
    const token = new Headers(init?.headers).get('authorization')!.slice(7);
    const user = auth.userOf(token);
    if (!user) return Response.json({ error: 'Sign in again.' }, { status: 401 });
    try {
      if (url.pathname === '/api/hooks')
        return Response.json(await tendHooks(sql, user, JSON.parse(String(init?.body))));
      if (url.pathname === '/api/sync')
        return Response.json(await synchronizeAccount(sql, user, JSON.parse(String(init?.body))));
      if (url.pathname === '/api/worker') {
        const asked = JSON.parse(String(init?.body)) as Record<string, unknown>;
        works.asked.push(asked);
        if (asked.step === 'on' || asked.step === 'off') works.on = asked.step === 'on';
        return Response.json({ on: works.on, device: workDevice });
      }
      if (url.pathname === '/api/notify')
        return Response.json(
          await sendNotice(sql, user, JSON.parse(String(init?.body)), async (messages) => {
            for (const message of messages) if ('title' in message) rung.push(message);
            return [];
          }),
        );
      if (url.pathname === '/api/activities') {
        pushed.push(String(init?.body));
        return Response.json({ sent: 0 });
      }
      if (url.pathname === '/api/visits')
        return Response.json(await visits(sql, user, JSON.parse(String(init?.body)), false));
      if (url.pathname === '/api/billing') {
        bought.push(JSON.parse(String(init?.body)));
        return Response.json({ url: page });
      }
      return Response.json(
        init?.method === 'DELETE'
          ? await removeAccount(sql, user)
          : {
              ...(await accountExists(sql, user)),
              id: user,
              ...(works.offered ? { work: { on: works.on, device: workDevice } } : {}),
              ...(plan ? { plan } : {}),
              ...(billing ? { billing } : {}),
            },
      );
    } catch (error) {
      if (!(error instanceof ServiceError)) throw error;
      return Response.json({ error: error.message }, { status: error.status });
    }
  };
  return {
    request,
    sql,
    seen,
    auth,
    sell: (next: unknown) => (plan = next),
    bill: (next: unknown) => (billing = next),
    pageIs: (next: string) => (page = next),
    bought,
    rung,
    pushed,
    works,
  };
}

type World = Awaited<ReturnType<typeof world>>;

function device(
  { auth }: World,
  request: typeof fetch,
  durable = true,
  hooks: AccountOptions['hooks'] = { list: () => [], receive: async () => {} },
  emailSignIn = true,
  worker = false,
  rest: Partial<AccountOptions> = {},
) {
  const secrets = new Map<string, string>();
  const vault: Vault = {
    get: (id) => secrets.get(id),
    set: (id, _url, value) => void secrets.set(id, value),
    delete: (id) => void secrets.delete(id),
  };
  let page: URL | undefined;
  const account = createAccount({
    vault,
    durable,
    request,
    hooks,
    emailSignIn,
    worker,
    callback: () => 'http://127.0.0.1:47831/oauth/callback',
    openPage: (url) => (page = url),
    ...rest,
  });
  return {
    account,
    opened: () => page?.href,
    secrets,
    workspace: createWorkspace(),
    async signIn(user: string) {
      await account.act('sign-in', { provider: 'google' });
      return account.finish(auth.consent(page!.href, user));
    },
    async sync(keep = true) {
      const answer = (await account.act('sync', {
        workspace: JSON.parse(JSON.stringify(this.workspace)) as unknown,
      })) as { ticket: string; changed: boolean; workspace?: Workspace };
      if (!keep) return;
      if (answer.workspace) this.workspace = answer.workspace;
      await account.act('keep', { ticket: answer.ticket });
    },
    code: async () => ((await account.act('reveal', {})) as { code: string }).code,
  };
}

test('the first device makes a code and the second one needs it', async () => {
  const here = await world();
  const { request } = here;
  const laptop = device(here, request);
  assert.equal(laptop.account.status().state, 'off');
  assert.equal(await laptop.signIn('ann'), true);
  const { device: named, ...shown } = laptop.account.status();
  assert.ok(named?.id && named.name);
  assert.deepEqual(shown, {
    state: 'on',
    label: 'ann@example.com',
    error: '',
    keys: true,
    plan: 'basic',
  });
  laptop.workspace = addTask(laptop.workspace, { id: 't', title: 'Pay rent' });
  await laptop.sync();

  const other = device(here, request);
  await other.signIn('ann');
  assert.equal(other.account.status().state, 'code');
  await assert.rejects(other.account.act('code', { code: 'WRONG' }), { status: 400 });
  const stranger = device(here, request);
  await stranger.signIn('bob');
  await assert.rejects(other.account.act('code', { code: await stranger.code() }), {
    status: 400,
  });
  await other.account.act('code', { code: (await laptop.code()).toLowerCase() });
  await other.sync();
  assert.equal(other.workspace.tasks[0]?.title, 'Pay rent');
});

test('a computer tells the phones of an event, with nothing the service can read', async () => {
  const here = await world();
  const laptop = device(here, here.request);
  await laptop.signIn('ann');
  await laptop.sync();
  const keys = await openKeys(await laptop.code());
  await saveDevice(here.sql, 'ann', {
    proof: keys.proof,
    id: 'phone',
    token: 'ExponentPushToken[abc]',
    want: [await keys.name('notice:waiting')],
  });
  await laptop.account.act('notify', { id: 'message-1', kind: 'waiting', roomId: 'room-1' });
  const [push] = here.rung;
  assert.doesNotMatch(JSON.stringify(push), /message-1|room-1|waiting/);
  assert.deepEqual(await keys.open(push!.data.id, push!.data.sealed), {
    kind: 'waiting',
    recordId: 'room-1',
  });
  for (const body of [{ id: 'm', kind: 'other', roomId: 'r' }, { kind: 'answer' }])
    await assert.rejects(async () => laptop.account.act('notify', body), { status: 400 });
});

test('the lock screen hears counts and times, and no name or text', async () => {
  const here = await world();
  const laptop = device(here, here.request);
  await laptop.signIn('ann');
  await laptop.sync();
  const state = { phase: 'working', done: 1, total: 2, since: 5, shape: 'mira' };
  await laptop.account.act('activity', {
    ref: 'work:room-trip',
    event: 'update',
    begin: true,
    state: { ...state, doing: 'Find trains', who: 'Mira' },
    title: 'Trip to Gdansk',
  });
  const [body] = here.pushed;
  assert.doesNotMatch(body!, /room-trip|Find trains|Mira|Gdansk/);
  const keys = await openKeys(await laptop.code());
  assert.deepEqual(JSON.parse(body!), {
    step: 'push',
    proof: keys.proof,
    activity: await keys.name('activity:work:room-trip'),
    event: 'update',
    state,
    begin: true,
  });
  for (const wrong of [{ ref: 'Trip to Gdansk', event: 'update' }, { ref: 'work:r' }])
    await assert.rejects(async () => laptop.account.act('activity', wrong), { status: 400 });
});

test('Maxelle in the cloud tells the lock screen of its own work', async () => {
  const here = await world();
  const laptop = device(here, here.request);
  await laptop.signIn('ann');
  await laptop.sync();
  const cloudy = device(here, here.request, true, undefined, true, true);
  for (const name of ['account:session', 'account:code'])
    cloudy.secrets.set(name, laptop.secrets.get(name)!);
  await cloudy.account.act('activity', { ref: 'work:r1', event: 'end' });
  assert.equal(JSON.parse(here.pushed[0]!).event, 'end');
});

test('API keys travel sealed, and only while the switch is on', async () => {
  const here = await world();
  const { request } = here;
  const bodies: string[] = [];
  const watched: typeof fetch = (input, init) => {
    bodies.push(typeof init?.body === 'string' ? init.body : '');
    return request(input, init);
  };
  const laptop = device(here, watched);
  await laptop.signIn('ann');
  const exchange = async (from: typeof laptop, openai: string | null) => {
    const { ticket, apiKeys } = (await from.account.act('sync', {
      workspace: from.workspace,
      apiKeys: { openai },
    })) as { ticket: string; apiKeys?: { openai: string | null } };
    await from.account.act('keep', { ticket });
    return apiKeys;
  };
  assert.equal(await exchange(laptop, 'sk-from-the-laptop'), undefined);
  assert.ok(!bodies.join().includes('sk-from-the-laptop'));
  assert.ok(![...laptop.secrets.values()].join().includes('sk-from-the-laptop'));

  const other = device(here, watched);
  await other.signIn('ann');
  await other.account.act('code', { code: await laptop.code() });
  await other.account.act('keys-off', {});
  assert.equal(other.account.status().keys, false);
  assert.equal(await exchange(other, null), undefined);
  await other.account.act('keys-on', {});
  assert.deepEqual(await exchange(other, null), { openai: 'sk-from-the-laptop' });
});

test('the plan arrives with the sign-in, is not asked for every time, and leaves with the account', async () => {
  const here = await world();
  const { request, seen, sell } = here;
  const laptop = device(here, request);
  sell('premium');
  await laptop.signIn('ann');
  assert.equal(laptop.account.status().plan, 'premium');
  await laptop.sync();
  assert.equal(laptop.account.status().plan, 'premium');
  const asked = () => seen.filter((path) => path === '/api/account').length;
  const before = asked();
  await laptop.sync();
  assert.equal(asked(), before);
  await laptop.account.act('leave', {});
  assert.equal(laptop.account.status().plan, 'basic');
});

test('a plan changed on the service stays until Sync now or a refresh asks again', async () => {
  const here = await world();
  const { request, seen, sell } = here;
  const laptop = device(here, request);
  sell('basic');
  await laptop.signIn('ann');
  await laptop.sync();
  assert.equal(laptop.account.status().plan, 'basic');
  sell('ultimate');
  const asked = () => seen.filter((path) => path === '/api/account').length;
  const before = asked();
  await laptop.sync();
  assert.equal(asked(), before);
  assert.equal(laptop.account.status().plan, 'basic');
  const shown = (await laptop.account.act('refresh', {})) as { plan: string };
  assert.equal(shown.plan, 'ultimate');
  assert.equal(laptop.account.status().plan, 'ultimate');
  assert.equal(asked(), before + 1);
  sell('premium');
  await laptop.account.act('refresh', {});
  assert.equal(laptop.account.status().plan, 'premium');
  const after = asked();
  await laptop.sync();
  assert.equal(asked(), after);
  assert.equal(laptop.account.status().plan, 'premium');
});

test('a plan is not shown once the session ends, nor to the next person', async () => {
  const here = await world();
  const { request, auth, sell } = here;
  auth.lifetime = 1;
  const laptop = device(here, request);
  sell('ultimate');
  await laptop.signIn('ann');
  await laptop.sync();
  assert.equal(laptop.account.status().plan, 'ultimate');
  auth.endSessions();
  await assert.rejects(laptop.sync(), { status: 401 });
  assert.equal(laptop.account.status().plan, 'basic');
  sell('premium');
  await laptop.signIn('ann');
  await laptop.sync();
  assert.equal(laptop.account.status().plan, 'premium');
  sell(undefined);
  await laptop.signIn('bob');
  assert.equal(laptop.account.status().plan, 'basic');
});

test('only a payment page of Stripe opens, and the plan is looked up right after it', async () => {
  const here = await world();
  const { request, sell, bill, pageIs, bought } = here;
  const laptop = device(here, request);
  bill({ open: true, subscribed: false, credits: 0 });
  await laptop.signIn('ann');
  await laptop.sync();
  assert.deepEqual(laptop.account.status().billing, {
    open: true,
    subscribed: false,
    credits: 0,
  });
  for (const unsafe of [
    'http://checkout.stripe.com/c/1',
    'https://checkout.stripe.com.example.com/c/1',
    'https://user@checkout.stripe.com/c/1',
    'https://checkout.stripe.com:8443/c/1',
    'https://stripe.com/c/1',
    'javascript:alert(1)',
    'not a page',
  ]) {
    pageIs(unsafe);
    const before = laptop.opened();
    await assert.rejects(laptop.account.act('checkout', { plan: 'premium' }), { status: 502 });
    assert.equal(laptop.opened(), before, unsafe);
  }
  await assert.rejects(laptop.account.act('checkout', { plan: 'basic' }), { status: 400 });
  bought.length = 0;
  pageIs('https://billing.stripe.com/p/1');
  await laptop.account.act('portal', {});
  assert.equal(laptop.opened(), 'https://billing.stripe.com/p/1');
  pageIs('https://checkout.stripe.com/c/1');
  await laptop.account.act('credits', {});
  await laptop.account.act('checkout', { plan: 'ultimate' });
  assert.equal(laptop.opened(), 'https://checkout.stripe.com/c/1');
  assert.deepEqual(bought, [
    { step: 'portal' },
    { step: 'credits' },
    { step: 'checkout', plan: 'ultimate' },
  ]);
  sell('ultimate');
  await laptop.sync();
  assert.equal(laptop.account.status().plan, 'ultimate');
  await laptop.account.act('leave', {});
  assert.equal(laptop.account.status().billing, undefined);
});

test('the window waits until the sign-in is complete', async () => {
  const here = await world();
  const { request } = here;
  const during: string[] = [];
  const laptop = device(here, (input, init) => {
    during.push(laptop.account.status().state);
    return request(input, init);
  });
  await laptop.signIn('ann');
  assert.deepEqual(during, ['signing-in', 'signing-in']);
  assert.equal(laptop.account.status().state, 'on');
});

test('a merge that was never saved here does not delete anything elsewhere', async () => {
  const here = await world();
  const { request } = here;
  const laptop = device(here, request);
  await laptop.signIn('ann');
  await laptop.sync();
  const other = device(here, request);
  await other.signIn('ann');
  await other.account.act('code', { code: await laptop.code() });
  await other.sync();
  laptop.workspace = addTask(laptop.workspace, { id: 't', title: 'Pay rent' });
  await laptop.sync();
  await other.sync(false);
  await other.sync();
  await laptop.sync();
  assert.equal(other.workspace.tasks.length, 1);
  assert.equal(laptop.workspace.tasks.length, 1);
});

test('a session renews once for several callers and ends when it is refused', async () => {
  const here = await world();
  const { request, auth } = here;
  auth.lifetime = 1;
  const laptop = device(here, request);
  await laptop.signIn('ann');
  await laptop.sync();
  assert.ok(auth.seen.includes('/token?grant_type=refresh_token'));
  auth.endSessions();
  await assert.rejects(laptop.sync(), { status: 401 });
  assert.equal(laptop.account.status().state, 'off');
  const code = await laptop.code();
  assert.ok(code);
  await laptop.signIn('ann');
  assert.equal(await laptop.code(), code);
  await laptop.signIn('bob');
  assert.notEqual(await laptop.code(), code);
});

test('a lost answer to a renewal, or a failing service, keeps the person', async () => {
  const here = await world();
  const { request, auth } = here;
  auth.lifetime = 1;
  let lose = false;
  let down = 0;
  const laptop = device(here, async (input, init) => {
    if (!String(input).includes('grant_type=refresh_token')) return request(input, init);
    if (down) return Response.json({}, { status: down });
    const answer = await request(input, init);
    // The service rotated the token, and this computer never heard of it.
    if (!lose) return answer;
    lose = false;
    throw new Error('The connection dropped.');
  });
  await laptop.signIn('ann');
  lose = true;
  await assert.rejects(laptop.sync(), { status: 503 });
  await laptop.sync();
  for (down of [500, 429, 401]) {
    await assert.rejects(laptop.sync(), { status: 503 });
    assert.equal(laptop.account.status().state, 'on');
  }
});

test('a code from an email sets the password and signs in, after a wrong one and not too often', async () => {
  const here = await world();
  const { request, auth } = here;
  const laptop = device(here, request);
  const password = 'river-lamp-42';
  const act = (step: string, body: Record<string, string> = {}) => laptop.account.act(step, body);
  await assert.rejects(act('email', { email: 'ann' }), { status: 400 });
  await assert.rejects(act('otp', { code: '123456', password }), /Ask for a new code/);
  auth.mailBroken = true;
  await assert.rejects(act('email', { email: 'ann@example.com' }), {
    status: 503,
    message: 'The email could not be sent. Try again in a few minutes.',
  });
  auth.mailBroken = false;
  await act('email', { email: ' ann@example.com ' });
  assert.equal(laptop.account.status().mail?.email, 'ann@example.com');
  await assert.rejects(act('email', { email: 'ann@example.com' }), { status: 429 });
  const sent = auth.codeFor('ann@example.com');
  await assert.rejects(act('otp', { code: '12', password }), /6 digits/);
  await assert.rejects(act('otp', { code: '000000', password }), {
    status: 400,
    message: 'That code is wrong or has expired.',
  });
  auth.limited = true;
  await assert.rejects(act('otp', { code: sent, password }), {
    status: 429,
    message: 'Too many tries. Wait 42 seconds and try again.',
  });
  auth.limited = false;
  await assert.rejects(act('otp', { code: sent, password: 'short' }), /at least 10 characters/);
  // The code is spent by now, and works on until a password is accepted.
  await assert.rejects(act('otp', { code: sent, password: 'password12' }), {
    status: 400,
    message: 'That password is easy to guess or known from a leak. Choose another one.',
  });
  await act('otp', { code: sent, password });
  const { state, label, mail } = laptop.account.status();
  assert.deepEqual([state, label, mail], ['on', 'ann@example.com', undefined]);

  // Another address takes the place of the first, and can be given up.
  const other = device(here, request);
  await other.account.act('email', { email: 'bob@example.com' });
  await other.account.act('email', { email: 'ben@example.com' });
  assert.equal(other.account.status().mail?.email, 'ben@example.com');
  await other.account.act('cancel', {});
  assert.equal(other.account.status().mail, undefined);
});

test('an email and a password sign in, and a new password ends the other sessions', async () => {
  const here = await world();
  const { request, auth } = here;
  const email = 'ann@example.com';
  const enter = (at: ReturnType<typeof device>, password: string) =>
    at.account.act('password', { email, password });
  const reset = async (at: ReturnType<typeof device>, password: string) => {
    await at.account.act('email', { email });
    await at.account.act('otp', { code: auth.codeFor(email), password });
  };
  const wrong = { status: 400, message: 'The email or the password is wrong.' };
  const laptop = device(here, request);
  await assert.rejects(enter(laptop, 'river-lamp-42'), wrong);
  await reset(laptop, 'river-lamp-42');
  const other = device(here, request);
  await assert.rejects(enter(other, 'river-lamp-43'), wrong);
  await assert.rejects(enter(other, ''), /Enter your password/);
  assert.equal(other.account.status().state, 'off');
  await enter(other, 'river-lamp-42');
  assert.equal(other.account.status().label, email);
  assert.equal(auth.sessionsOf('ann'), 2);
  // The same password again is no reason to refuse.
  await reset(device(here, request), 'river-lamp-42');
  await reset(device(here, request), 'another-lamp-7');
  assert.equal(auth.sessionsOf('ann'), 1);
  await assert.rejects(enter(device(here, request), 'river-lamp-42'), wrong);
});

test('while the email sign-in is off its steps are refused and nothing is asked', async () => {
  const here = await world();
  const laptop = device(here, here.request, true, undefined, false);
  for (const [step, body] of [
    ['email', { email: 'ann@example.com' }],
    ['otp', { code: '123456' }],
    ['password', { email: 'ann@example.com', password: 'river-lamp-42' }],
  ] as const)
    await assert.rejects(laptop.account.act(step, body), { status: 404 });
  assert.deepEqual(here.auth.seen, []);
});

test('the state of the browser return is bound to one attempt and works once', async () => {
  const here = await world();
  const { request, auth } = here;
  const laptop = device(here, request);
  await assert.rejects(laptop.account.act('sign-in', { provider: 'x' }), { status: 400 });
  await laptop.account.act('sign-in', { provider: 'github' });
  const page = new URL(laptop.opened()!);
  assert.equal(page.origin + page.pathname, cloud.auth + '/authorize');
  assert.equal(page.searchParams.get('provider'), 'github');
  assert.equal(page.searchParams.get('code_challenge_method'), 's256');
  assert.match(
    page.searchParams.get('redirect_to')!,
    /^http:\/\/127\.0\.0\.1:47831\/oauth\/callback\?state=[\w-]{32}$/,
  );
  const back = auth.consent(page.href, 'ann');
  assert.equal(await laptop.account.finish(back), true);
  assert.equal(await laptop.account.finish(back), false);

  await laptop.account.act('leave', {});
  await laptop.account.act('sign-in', { provider: 'google' });
  const state = new URL(new URL(laptop.opened()!).searchParams.get('redirect_to')!).searchParams;
  await assert.rejects(
    laptop.account.finish(
      new URLSearchParams({ state: state.get('state')!, error: 'access_denied' }),
    ),
    /cancelled/,
  );
  assert.equal(laptop.account.status().error, 'Signing in was cancelled.');
});

test('signing out ends the session of this device only', async () => {
  const here = await world();
  const { request, auth } = here;
  const laptop = device(here, request);
  const studio = device(here, request);
  await laptop.signIn('ann');
  await studio.signIn('ann');
  assert.equal(auth.sessionsOf('ann'), 2);
  await laptop.account.act('leave', {});
  assert.equal(auth.sessionsOf('ann'), 1);
  assert.ok(auth.seen.includes('/logout?scope=local'));
});

test('a session of the sign-in used before Supabase asks to sign in again', async () => {
  const here = await world();
  const asked: string[] = [];
  const laptop = device(here, (input) => {
    asked.push(String(input));
    return Promise.resolve(Response.json({}));
  });
  laptop.secrets.set(
    'account:session',
    JSON.stringify({ user: 'user_1', label: 'a', access: 'x', refresh: 'r', expires: 9e15 }),
  );
  await assert.rejects(laptop.account.act('erase', {}), { status: 401 });
  assert.equal(laptop.account.status().state, 'off');
  assert.equal(laptop.account.status().error, 'Sign in again to keep syncing.');
  assert.deepEqual(asked, []);
});

test('signing in again keeps the sync code of the same account', async () => {
  const here = await world();
  const { request } = here;
  const laptop = device(here, (input, init) =>
    String(input) === cloud.origin + '/api/account'
      ? Promise.resolve(Response.json({ exists: true, id: 'user_1' }))
      : request(input, init),
  );
  laptop.secrets.set('account:owner', '"user_1"');
  laptop.secrets.set('account:code', '"kept"');
  await laptop.signIn('ann');
  assert.equal(await laptop.code(), 'kept');
});

test('deleting the account signs out and forgets the code', async () => {
  const here = await world();
  const { request } = here;
  const asked: string[] = [];
  const laptop = device(here, (input, init) => {
    asked.push(`${init?.method} ${String(input)}`);
    return request(input, init);
  });
  await laptop.signIn('ann');
  await laptop.account.act('delete', {});
  assert.ok(asked.includes(`DELETE ${cloud.origin}/api/account?everything=1`));
  assert.equal(laptop.account.status().state, 'off');
  assert.equal(await laptop.code(), '');
});

test('erasing the copy leaves every device with its own data', async () => {
  const here = await world();
  const { request } = here;
  const laptop = device(here, request);
  await laptop.signIn('ann');
  laptop.workspace = addTask(laptop.workspace, { id: 't', title: 'Pay rent' });
  await laptop.sync();
  const other = device(here, request);
  await other.signIn('ann');
  await other.account.act('code', { code: await laptop.code() });
  await other.sync();
  await laptop.account.act('erase', {});
  assert.equal(laptop.account.status().state, 'off');
  assert.deepEqual([...laptop.secrets.keys()], ['account:device']);
  await assert.rejects(other.sync(), { status: 410 });
  assert.equal(other.account.status().state, 'off');
  assert.equal(other.secrets.has('account:plan'), false);
  assert.equal(other.workspace.tasks.length, 1);
});

test('without the code, erasing the copy starts a new one from this device', async () => {
  const here = await world();
  const { request } = here;
  const old = device(here, request);
  await old.signIn('ann');
  await old.sync();
  const before = await old.code();
  const laptop = device(here, request);
  laptop.workspace = addTask(laptop.workspace, { id: 't', title: 'Pay rent' });
  await laptop.signIn('ann');
  assert.equal(laptop.account.status().state, 'code');
  await laptop.account.act('erase', {});
  assert.equal(laptop.account.status().state, 'on');
  assert.notEqual(await laptop.code(), before);
  await laptop.sync();
  await assert.rejects(old.sync());
  assert.notEqual(old.account.status().error, '');

  const phone = device(here, request);
  await phone.signIn('ann');
  await phone.account.act('code', { code: await laptop.code() });
  await phone.sync();
  assert.deepEqual(
    phone.workspace.tasks.map(({ title }) => title),
    ['Pay rent'],
  );
});

test('someone else’s sign-in and a missing credential store are refused', async () => {
  const here = await world();
  const { request } = here;
  const laptop = device(here, request);
  await laptop.account.act('sign-in', { provider: 'google' });
  assert.equal(
    await laptop.account.finish(new URLSearchParams({ state: 'x', code: 'eve' })),
    false,
  );
  assert.equal(laptop.account.status().state, 'signing-in');
  await assert.rejects(
    device(here, request, false).account.act('sign-in', { provider: 'google' }),
    (error: unknown) => {
      assert.equal((error as { status: number }).status, 503);
      const message = error instanceof Error ? error.message : '';
      assert.match(message, /credential store of this computer/);
      assert.doesNotMatch(message, /try again/);
      if (process.platform === 'linux') {
        assert.match(message, /GNOME Keyring or KWallet, then quit Maxelle and open it again\./);
        assert.match(message, /docs\/linux\.md/);
      } else if (process.platform === 'darwin' || process.platform === 'win32') {
        assert.match(message, /then fully quit Maxelle and open it again\./);
      } else {
        assert.match(message, /then quit Maxelle and open it again\./);
      }
      assert.ok(message.length <= 300);
      return true;
    },
  );
  await assert.rejects(device(here, request, false).account.act('email', { email: 'a@b.pl' }), {
    status: 503,
  });
  await assert.rejects(laptop.account.act('constructor', {}), { status: 404 });
});

test('one computer takes an automation, and the other one sees who runs it', async () => {
  const here = await world();
  const { request } = here;
  const laptop = device(here, request);
  const studio = device(here, request);
  await laptop.signIn('ann');
  await laptop.sync();
  await studio.signIn('ann');
  await studio.account.act('code', { code: await laptop.code() });
  laptop.workspace = saveAutomation(laptop.workspace, {
    id: 'news',
    title: 'News',
    agentId: 'maxelle',
    instruction: 'Read the news',
    days: [1],
    time: '08:00',
  });
  await laptop.sync();
  await studio.sync();
  const { id } = laptop.account.status().device!;
  assert.equal(laptop.workspace.automations?.[0]?.runsOn?.id, id);
  assert.equal(studio.workspace.automations?.[0]?.runsOn?.id, id);
  await laptop.account.act('leave', {});
  assert.equal(laptop.account.status().device?.id, id);
});

test('an event left on the service reaches the right computer once, sealed on the way', async () => {
  const here = await world();
  const { request, sql } = here;
  const seen: { id: string; headers: Record<string, string>; text: string }[] = [];
  let list = [{ id: 'gh', mark: 'one' }];
  let broken = false;
  const laptop = device(here, request, true, {
    list: () => list,
    async receive(id, headers, raw) {
      if (broken) throw new Error('The disk is full.');
      if (headers['x-hub-signature-256'] === 'sha256=bad') throw new ApiError(401, 'Wrong.');
      seen.push({ id, headers, text: raw.toString('utf8') });
    },
  });
  assert.equal(laptop.account.hookAddress('gh', 'one'), undefined);
  await laptop.signIn('ann');
  await laptop.sync();
  const address = laptop.account.hookAddress('gh', 'one')!;
  assert.match(address, /^https:\/\/maxelle\.ai\/hooks\/[\w-]{43}$/);
  const box = address.split('/').at(-1)!;
  const leave = (text: string, signature = 'sha256=ok') =>
    leaveHook(
      sql,
      box,
      new Headers({
        'X-GitHub-Event': 'issues',
        'X-Hub-Signature-256': signature,
        'X-Forwarded-For': '203.0.113.7',
        Authorization: 'Bearer secret',
      }),
      new TextEncoder().encode(text),
    );
  await leave('{"title":"Zażółć"}');
  await leave('{"title":"forged"}', 'sha256=bad');
  const { rows } = await sql.query('select sealed from maxelle.hook_mail');
  assert.equal(rows.length, 2);
  assert.doesNotMatch(String(rows[0]!.sealed), /title/);

  // What could not be saved here stays there.
  broken = true;
  await laptop.account.tendHooks();
  assert.equal((await sql.query('select 1 from maxelle.hook_mail')).rows.length, 2);
  broken = false;
  await laptop.account.tendHooks();
  await laptop.account.tendHooks();
  assert.deepEqual(seen, [
    {
      id: 'gh',
      headers: { 'x-github-event': 'issues', 'x-hub-signature-256': 'sha256=ok' },
      text: '{"title":"Zażółć"}',
    },
  ]);
  assert.equal((await sql.query('select 1 from maxelle.hook_mail')).rows.length, 0);

  // Somebody else cannot take over the address, and a removed webhook loses it.
  const other = device(here, request);
  await other.signIn('ben');
  await other.sync();
  const { code } = (await other.account.act('reveal', {})) as { code: string };
  const { proof } = await openKeys(code);
  const { open } = await envelopeKeys();
  await tendHooks(sql, 'ben', { proof, device: 'x', open, boxes: [box], got: [] });
  const kept = await sql.query('select user_id, open from maxelle.hook_boxes');
  assert.deepEqual(
    kept.rows.map((row) => [row.user_id, row.open === open]),
    [['ann', false]],
  );
  list = [{ id: 'gh', mark: 'two' }];
  await laptop.account.tendHooks();
  await assert.rejects(leave('{}'), /nothing at this address/);
  assert.notEqual(laptop.account.hookAddress('gh', 'two'), address);
  await laptop.account.act('erase', {});
  assert.equal((await sql.query('select 1 from maxelle.hook_boxes')).rows.length, 0);
});

test('an address holds a limited number of small events', async () => {
  const here = await world();
  const { request, sql } = here;
  const laptop = device(here, request, true, {
    list: () => [{ id: 'gh', mark: 'one' }],
    receive: async () => {},
  });
  await laptop.signIn('ann');
  await laptop.sync();
  const box = laptop.account.hookAddress('gh', 'one')!.split('/').at(-1)!;
  await assert.rejects(leaveHook(sql, box, [], new Uint8Array(hookLimits.body + 1)), /too large/);
  await sql.query(
    "insert into maxelle.hook_mail (id, box, sealed) select 'm' || n, $1, 'x' from generate_series(1, $2::int) n",
    [box, hookLimits.waiting],
  );
  await assert.rejects(leaveHook(sql, box, [], new Uint8Array(2)), /Too many/);
  await assert.rejects(leaveHook(sql, 'A'.repeat(43), [], new Uint8Array(2)), /nothing at/);
});

test('the code reaches the cloud only when the person lets it work, and what it ran comes back', async () => {
  const here = await world();
  here.sell('premium');
  here.works.offered = true;
  const laptop = device(here, here.request);
  await laptop.signIn('ann');
  await laptop.sync();
  assert.equal(laptop.account.status().work?.on, false);
  assert.equal(here.works.asked.length, 0);
  await laptop.account.act('work-on', {});
  const [on] = here.works.asked;
  assert.equal(on!.code, await laptop.code());
  assert.ok(on!.zone);
  const { work, device: own } = laptop.account.status();
  assert.equal(work?.on, true);

  laptop.workspace = saveAutomation(laptop.workspace, {
    id: 'news',
    title: 'News',
    agentId: 'maxelle',
    instruction: 'Read the news',
    days: [1],
    time: '08:00',
  });
  laptop.workspace = moveAutomation(laptop.workspace, 'news', work!.device!);
  await laptop.sync();
  await laptop.sync();
  const told = here.works.asked.filter(({ step }) => step === 'due');
  assert.equal(told.length, 1);
  assert.deepEqual(Object.keys(told[0]!), ['step', 'due']);
  assert.ok(Date.parse(String(told[0]!.due)) > Date.now());
  assert.equal(laptop.workspace.automations![0]!.runsOn?.id, 'cloud-1');

  await laptop.account.act('work-off', {});
  assert.equal(laptop.account.status().work?.on, false);
  await laptop.sync();
  assert.equal(laptop.workspace.automations![0]!.runsOn?.id, own!.id);
});

test('a computer hears when another one sent something, and says goodbye', async () => {
  const here = await world();
  const realtime = fakeRealtime((token) => {
    const person = here.auth.userOf(token);
    return person && 'uuid-' + person;
  });
  const server = socketServer({ port: 0, host: '127.0.0.1' });
  server.on('connection', (socket) => realtime.connect(socket));
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as { port: number };
  const computer = () =>
    device(here, here.request, true, undefined, true, false, {
      socket: () => new WebSocket(`ws://127.0.0.1:${port}`),
      lookMs: 300,
    });
  const look = async (from: ReturnType<typeof computer>) =>
    (await from.account.act('look', {})) as { look: boolean };

  const signedOut = computer();
  assert.deepEqual(await look(signedOut), { look: false });
  assert.equal(realtime.connections, 0);

  const laptop = computer();
  await laptop.signIn('ann');
  await laptop.sync();
  const desk = computer();
  await desk.signIn('ann');
  await desk.account.act('code', { code: await laptop.code() });
  // Joining counts as news, since something may have come while it was away.
  assert.deepEqual(await look(desk), { look: true });
  assert.deepEqual(await look(laptop), { look: true });
  const waiting = look(desk);
  laptop.workspace = addTask(laptop.workspace, { id: 't', title: 'Pay rent' });
  await laptop.sync();
  assert.deepEqual(await waiting, { look: true });
  await laptop.sync();
  assert.deepEqual(await look(desk), { look: false });
  const said = realtime.received.filter(({ event }) => event === 'broadcast');
  assert.equal(said.length, 1);
  assert.deepEqual(said[0]!.payload.payload, {});

  const gone = look(desk);
  await desk.account.act('leave', {});
  assert.deepEqual(await gone, { look: false });
  laptop.account.close();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(realtime.received.filter(({ event }) => event === 'phx_leave').length, 2);
  realtime.drop();
  server.close();
});

test('the way to visited places is open while syncing, and leaving says to forget them', async () => {
  const here = await world();
  let forgot = 0;
  const open = () =>
    device(here, here.request, true, undefined, true, false, { forgot: () => void forgot++ });
  const laptop = open();
  assert.equal(laptop.account.visits!.computer(), undefined);
  await laptop.signIn('ann');
  await laptop.sync();
  assert.ok(laptop.account.visits!.computer());
  assert.deepEqual(await laptop.account.visits!.ask({ step: 'take', box: 'b'.repeat(43) }), {
    gone: true,
  });
  for (const step of ['leave', 'delete', 'erase']) {
    const before = forgot;
    if (step !== 'leave') await laptop.signIn('ann');
    await laptop.account.act(step, {});
    assert.ok(forgot > before, step);
  }
  const cloud = device(here, here.request, true, undefined, true, true);
  assert.equal(cloud.account.visits, undefined);
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

async function until(condition: () => boolean): Promise<void> {
  const end = performance.now() + 5000;
  while (performance.now() < end) {
    if (condition()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error('The expected request did not start.');
}

async function heldPlans() {
  const here = await world();
  const held: ReturnType<typeof deferred>[] = [];
  const control = { hold: 0, offline: false, asked: 0 };
  const request: typeof fetch = async (input, init) => {
    if (new URL(String(input)).pathname === '/api/account' && init?.method === 'GET') {
      control.asked++;
      if (control.offline) throw new Error('offline');
      const answer = await here.request(input, init);
      if (control.hold > 0) {
        control.hold--;
        const gate = deferred();
        held.push(gate);
        await gate.promise;
      }
      return answer;
    }
    return here.request(input, init);
  };
  const laptop = device(here, request);
  here.works.offered = true;
  here.works.on = true;
  here.sell('ultimate');
  here.bill({ open: true, subscribed: true, credits: 10 });
  return { here, laptop, held, control };
}

for (const ending of ['leave', 'delete'] as const) {
  test('a late refresh writes nothing of the account back after ' + ending, async () => {
    const { laptop, held, control } = await heldPlans();
    await laptop.signIn('ann');
    await laptop.sync();
    control.hold = 1;
    const pending = laptop.account.act('refresh', {});
    await until(() => held.length === 1);
    await laptop.account.act(ending, {});
    held[0]!.resolve();
    assert.equal(((await pending) as { state: string }).state, 'off');
    assert.equal(laptop.account.status().state, 'off');
    for (const name of ['session', 'plan', 'billing', 'work'])
      assert.equal(laptop.secrets.has('account:' + name), false, name);
  });
}

test('a late refresh of the previous account leaves the next account as it is', async () => {
  const { here, laptop, held, control } = await heldPlans();
  await laptop.signIn('ann');
  await laptop.sync();
  control.hold = 1;
  const pending = laptop.account.act('refresh', {});
  await until(() => held.length === 1);
  await laptop.account.act('leave', {});
  here.sell('premium');
  here.bill({ open: true, subscribed: true, credits: 2 });
  here.works.on = false;
  await laptop.signIn('bob');
  await laptop.sync();
  const before = laptop.account.status();
  held[0]!.resolve();
  await pending;
  assert.deepEqual(laptop.account.status(), before);
  assert.equal(before.plan, 'premium');
  assert.equal(before.billing?.credits, 2);
  assert.equal(before.work?.on, false);
});

for (const newerFirst of [true, false]) {
  test(
    'only the newest refresh decides the plan when the newer answer comes ' +
      (newerFirst ? 'first' : 'last'),
    async () => {
      const { here, laptop, held, control } = await heldPlans();
      here.sell('basic');
      await laptop.signIn('ann');
      control.hold = 1;
      const background = laptop.sync();
      await until(() => held.length === 1);

      here.sell('ultimate');
      here.bill({ open: true, subscribed: true, credits: 99 });
      control.hold = 1;
      const first = laptop.account.act('refresh', {});
      const second = laptop.account.act('refresh', {});
      await until(() => held.length === 2);
      // Signing in, the background sync and one shared refresh.
      assert.equal(control.asked, 3);

      for (const index of newerFirst ? [1, 0] : [0, 1]) {
        held[index]!.resolve();
        await new Promise((resolve) => setImmediate(resolve));
      }
      await Promise.all([background, first, second]);
      assert.equal(laptop.account.status().plan, 'ultimate');
      assert.equal(laptop.account.status().billing?.credits, 99);
      await laptop.sync();
      assert.equal(control.asked, 3);
      assert.equal(laptop.account.status().plan, 'ultimate');
    },
  );
}

test('a late refresh does not undo a change of cloud work', async () => {
  const { laptop, held, control } = await heldPlans();
  await laptop.signIn('ann');
  await laptop.sync();
  control.hold = 1;
  const pending = laptop.account.act('refresh', {});
  await until(() => held.length === 1);
  await laptop.account.act('work-off', {});
  held[0]!.resolve();
  await pending;
  assert.equal(laptop.account.status().work?.on, false);
});

test('an invalidation during a shared refresh makes the next sync ask again', async () => {
  const { laptop, held, control } = await heldPlans();
  await laptop.signIn('ann');
  await laptop.sync();
  control.hold = 1;
  const pending = laptop.account.act('refresh', {});
  await until(() => held.length === 1);
  await laptop.account.voice({});
  held[0]!.resolve();
  await pending;
  const before = control.asked;
  await laptop.sync();
  assert.equal(control.asked, before + 1);
});

test('offline refreshes keep the last known plan and billing, and syncing still goes on', async () => {
  const { here, laptop, control } = await heldPlans();
  await laptop.signIn('ann');
  await laptop.sync();
  const before = laptop.account.status();
  control.offline = true;
  here.sell('basic');
  assert.deepEqual(await laptop.account.act('refresh', {}), before);
  await laptop.account.act('checkout', { plan: 'premium' });
  const asked = control.asked;
  await laptop.sync();
  assert.equal(control.asked, asked + 1);
  assert.deepEqual(laptop.account.status(), before);
  control.offline = false;
  assert.equal(((await laptop.account.act('refresh', {})) as { plan: string }).plan, 'basic');
});

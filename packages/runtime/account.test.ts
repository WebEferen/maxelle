import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { addTask, saveAutomation, createWorkspace, type Workspace } from '../core/index.js';
import { cloud } from '../sync/cloud.js';
import {
  accountExists,
  removeAccount,
  schema,
  ServiceError,
  synchronizeAccount,
  type Sql,
} from '../sync/service.js';
import { hookLimits, leaveHook, tendHooks } from '../sync/hooks.js';
import { ApiError } from '../integrations/errors.js';
import { envelopeKeys } from '../sync/envelope.js';
import { openKeys } from '../sync/seal.js';
import { createAccount, type AccountOptions } from './account.js';
import type { Vault } from '../integrations/vault.js';

const idToken = (sub: string) =>
  `x.${Buffer.from(JSON.stringify({ sub, email: sub + '@example.com' })).toString('base64url')}.x`;

/** Clerk and maxelle.ai as one stand-in. Refresh tokens work once, as they do there. */
async function world() {
  const db = new PGlite();
  await db.exec(schema);
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  const live = new Set<string>();
  const users = new Map<string, string>();
  const seen: string[] = [];
  let count = 0;
  let lifetime = 86_400;
  let plan: unknown;
  let billing: unknown;
  let page = 'https://checkout.stripe.com/c/1';
  const bought: unknown[] = [];
  const request: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    seen.push(url.pathname);
    if (url.origin === cloud.issuer) {
      const form = init?.body as URLSearchParams;
      if (url.pathname.endsWith('/revoke')) return new Response('{}');
      const user =
        form.get('grant_type') === 'refresh_token'
          ? live.delete(form.get('refresh_token')!)
            ? users.get(form.get('refresh_token')!)
            : undefined
          : form.get('code_verifier')
            ? form.get('code')!
            : undefined;
      if (!user) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      const refresh = 'refresh-' + ++count;
      live.add(refresh);
      users.set(refresh, user);
      users.set('access-' + count, user);
      return Response.json({
        access_token: 'access-' + count,
        refresh_token: refresh,
        id_token: idToken(user),
        expires_in: lifetime,
      });
    }
    const token = new Headers(init?.headers).get('authorization')!.slice(7);
    const user = users.get(token)!;
    try {
      if (url.pathname === '/api/hooks')
        return Response.json(await tendHooks(sql, user, JSON.parse(String(init?.body))));
      if (url.pathname === '/api/sync')
        return Response.json(await synchronizeAccount(sql, user, JSON.parse(String(init?.body))));
      if (url.pathname === '/api/billing') {
        bought.push(JSON.parse(String(init?.body)));
        return Response.json({ url: page });
      }
      return Response.json(
        init?.method === 'DELETE'
          ? await removeAccount(sql, user)
          : {
              ...(await accountExists(sql, user)),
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
    live,
    expireSoon: () => (lifetime = 1),
    sell: (next: unknown) => (plan = next),
    bill: (next: unknown) => (billing = next),
    pageIs: (next: string) => (page = next),
    bought,
  };
}

function device(
  request: typeof fetch,
  durable = true,
  hooks: AccountOptions['hooks'] = { list: () => [], receive: async () => {} },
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
    callback: () => 'http://127.0.0.1:47831/oauth/callback',
    openPage: (url) => (page = url),
  });
  return {
    account,
    opened: () => page?.href,
    secrets,
    workspace: createWorkspace(),
    async signIn(user: string) {
      await account.act('sign-in', {});
      return account.finish(
        new URLSearchParams({ state: page!.searchParams.get('state')!, code: user }),
      );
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
  const { request } = await world();
  const laptop = device(request);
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

  const other = device(request);
  await other.signIn('ann');
  assert.equal(other.account.status().state, 'code');
  await assert.rejects(other.account.act('code', { code: 'WRONG' }), { status: 400 });
  const stranger = device(request);
  await stranger.signIn('bob');
  await assert.rejects(other.account.act('code', { code: await stranger.code() }), {
    status: 400,
  });
  await other.account.act('code', { code: (await laptop.code()).toLowerCase() });
  await other.sync();
  assert.equal(other.workspace.tasks[0]?.title, 'Pay rent');
});

test('API keys travel sealed, and only while the switch is on', async () => {
  const { request } = await world();
  const bodies: string[] = [];
  const watched: typeof fetch = (input, init) => {
    bodies.push(typeof init?.body === 'string' ? init.body : '');
    return request(input, init);
  };
  const laptop = device(watched);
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

  const other = device(watched);
  await other.signIn('ann');
  await other.account.act('code', { code: await laptop.code() });
  await other.account.act('keys-off', {});
  assert.equal(other.account.status().keys, false);
  assert.equal(await exchange(other, null), undefined);
  await other.account.act('keys-on', {});
  assert.deepEqual(await exchange(other, null), { openai: 'sk-from-the-laptop' });
});

test('the plan arrives with a sync, is not asked for every time, and leaves with the account', async () => {
  const { request, seen, sell } = await world();
  const laptop = device(request);
  sell('premium');
  await laptop.signIn('ann');
  assert.equal(laptop.account.status().plan, 'basic');
  await laptop.sync();
  assert.equal(laptop.account.status().plan, 'premium');
  const asked = () => seen.filter((path) => path === '/api/account').length;
  const before = asked();
  await laptop.sync();
  assert.equal(asked(), before);
  await laptop.account.act('leave', {});
  assert.equal(laptop.account.status().plan, 'basic');
});

test('only a payment page of Stripe opens, and the plan is looked up right after it', async () => {
  const { request, sell, bill, pageIs, bought } = await world();
  const laptop = device(request);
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
  const { request } = await world();
  const during: string[] = [];
  const laptop = device((input, init) => {
    during.push(laptop.account.status().state);
    return request(input, init);
  });
  await laptop.signIn('ann');
  assert.deepEqual(during, ['signing-in', 'signing-in']);
  assert.equal(laptop.account.status().state, 'on');
});

test('a merge that was never saved here does not delete anything elsewhere', async () => {
  const { request } = await world();
  const laptop = device(request);
  await laptop.signIn('ann');
  await laptop.sync();
  const other = device(request);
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
  const { request, seen, live, expireSoon } = await world();
  expireSoon();
  const laptop = device(request);
  await laptop.signIn('ann');
  await laptop.sync();
  assert.ok(seen.filter((path) => path === '/oauth/token').length > 1);
  live.clear();
  await assert.rejects(laptop.sync(), { status: 401 });
  assert.equal(laptop.account.status().state, 'off');
  const code = await laptop.code();
  assert.ok(code);
  await laptop.signIn('ann');
  assert.equal(await laptop.code(), code);
  await laptop.signIn('bob');
  assert.notEqual(await laptop.code(), code);
});

test('erasing the copy leaves every device with its own data', async () => {
  const { request } = await world();
  const laptop = device(request);
  await laptop.signIn('ann');
  laptop.workspace = addTask(laptop.workspace, { id: 't', title: 'Pay rent' });
  await laptop.sync();
  const other = device(request);
  await other.signIn('ann');
  await other.account.act('code', { code: await laptop.code() });
  await other.sync();
  await laptop.account.act('erase', {});
  assert.equal(laptop.account.status().state, 'off');
  assert.deepEqual([...laptop.secrets.keys()], ['account:device']);
  await assert.rejects(other.sync(), { status: 410 });
  assert.equal(other.account.status().state, 'off');
  assert.equal(other.workspace.tasks.length, 1);
});

test('someone else’s sign-in and a missing credential store are refused', async () => {
  const { request } = await world();
  const laptop = device(request);
  await laptop.account.act('sign-in', {});
  assert.equal(
    await laptop.account.finish(new URLSearchParams({ state: 'x', code: 'eve' })),
    false,
  );
  assert.equal(laptop.account.status().state, 'signing-in');
  await assert.rejects(device(request, false).account.act('sign-in', {}), { status: 503 });
  await assert.rejects(laptop.account.act('constructor', {}), { status: 404 });
});

test('one computer takes an automation, and the other one sees who runs it', async () => {
  const { request } = await world();
  const laptop = device(request);
  const studio = device(request);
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
  const { request, sql } = await world();
  const seen: { id: string; headers: Record<string, string>; text: string }[] = [];
  let list = [{ id: 'gh', mark: 'one' }];
  let broken = false;
  const laptop = device(request, true, {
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
  const { rows } = await sql.query('select sealed from hook_mail');
  assert.equal(rows.length, 2);
  assert.doesNotMatch(String(rows[0]!.sealed), /title/);

  // What could not be saved here stays there.
  broken = true;
  await laptop.account.tendHooks();
  assert.equal((await sql.query('select 1 from hook_mail')).rows.length, 2);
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
  assert.equal((await sql.query('select 1 from hook_mail')).rows.length, 0);

  // Somebody else cannot take over the address, and a removed webhook loses it.
  const other = device(request);
  await other.signIn('ben');
  await other.sync();
  const { code } = (await other.account.act('reveal', {})) as { code: string };
  const { proof } = await openKeys(code);
  const { open } = await envelopeKeys();
  await tendHooks(sql, 'ben', { proof, device: 'x', open, boxes: [box], got: [] });
  const kept = await sql.query('select user_id, open from hook_boxes');
  assert.deepEqual(
    kept.rows.map((row) => [row.user_id, row.open === open]),
    [['ann', false]],
  );
  list = [{ id: 'gh', mark: 'two' }];
  await laptop.account.tendHooks();
  await assert.rejects(leave('{}'), /nothing at this address/);
  assert.notEqual(laptop.account.hookAddress('gh', 'two'), address);
  await laptop.account.act('erase', {});
  assert.equal((await sql.query('select 1 from hook_boxes')).rows.length, 0);
});

test('an address holds a limited number of small events', async () => {
  const { request, sql } = await world();
  const laptop = device(request, true, {
    list: () => [{ id: 'gh', mark: 'one' }],
    receive: async () => {},
  });
  await laptop.signIn('ann');
  await laptop.sync();
  const box = laptop.account.hookAddress('gh', 'one')!.split('/').at(-1)!;
  await assert.rejects(leaveHook(sql, box, [], new Uint8Array(hookLimits.body + 1)), /too large/);
  await sql.query(
    "insert into hook_mail (id, box, sealed) select 'm' || n, $1, 'x' from generate_series(1, $2::int) n",
    [box, hookLimits.waiting],
  );
  await assert.rejects(leaveHook(sql, box, [], new Uint8Array(2)), /Too many/);
  await assert.rejects(leaveHook(sql, 'A'.repeat(43), [], new Uint8Array(2)), /nothing at/);
});

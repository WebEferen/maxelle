import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, webcrypto } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { addTask, createWorkspace, type Workspace } from '@maxelle/core';
import { freshState, synchronize } from '../../../../packages/sync/engine.js';
import { sendParcel } from '../../../../packages/sync/parcel.js';
import { openKeys } from '../../../../packages/sync/seal.js';
import { fakeAuth, schema } from '../../../../packages/sync/testing.js';
import {
  accountExists,
  handParcel,
  planAlerts,
  saveDevice,
  removeAccount,
  synchronizeAccount,
  type Sql,
} from '../../../../packages/sync/service.js';
import { createAccount } from './account.js';
import { installCrypto } from './webcrypto.js';

async function service() {
  const db = new PGlite();
  await db.exec(schema);
  const sql: Sql = {
    query: async (text, values) => ({
      rows: (await db.query<Record<string, unknown>>(text, values)).rows,
    }),
  };
  return { db, sql };
}

function memory() {
  const data = new Map<string, string>();
  return {
    data,
    secrets: {
      get: async (name: string) => data.get(name) ?? null,
      set: async (name: string, value: string) => void data.set(name, value),
      delete: async (name: string) => void data.delete(name),
    },
    storage: {
      read: async (key: string) => data.get('s:' + key) ?? null,
      write: async (entries: Record<string, string | null>) => {
        for (const [key, value] of Object.entries(entries))
          if (value === null) data.delete('s:' + key);
          else data.set('s:' + key, value);
      },
    },
  };
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

function phone(sql: Sql, emailSignIn = true) {
  const store = memory();
  const seen: { url: string; body: string }[] = [];
  const auth = fakeAuth();
  let works: object | undefined;
  let plan: unknown;
  const control = {
    hold: 0,
    offline: false,
    user: 'user_1',
    billing: undefined as object | undefined,
    held: [] as (() => void)[],
  };
  const apple = { answer: (nonce: string): string | undefined => 'ola:' + nonce };
  const account = createAccount({
    emailSignIn,
    redirectUri: 'maxelle://sign-in',
    ...store,
    random: (size) => randomBytes(size),
    apple: async (nonce) => apple.answer(nonce),
    async authorize(url) {
      return 'maxelle://sign-in?' + auth.consent(url, 'ola').toString();
    },
    async request(url, init) {
      const body = String(init.body ?? '');
      seen.push({ url, body });
      const answered = auth.handle(url, init);
      if (answered) return answered;
      const user = control.user;
      const input = body ? JSON.parse(body) : undefined;
      if (url.endsWith('/api/account') && init.method === 'GET') {
        if (control.offline) throw new Error('offline');
        const answer = {
          ...(await accountExists(sql, user)),
          id: user,
          ...works,
          ...(plan ? { plan } : {}),
          ...(control.billing ? { billing: control.billing } : {}),
        };
        if (control.hold > 0) {
          control.hold--;
          await new Promise<void>((resolve) => control.held.push(resolve));
        }
        return json(answer);
      }
      if (url.endsWith('/api/worker')) {
        const work = { on: input.step !== 'off', device: { id: 'cloud-1', name: 'Cloud' } };
        if (input.step === 'on' || input.step === 'off') works = { work };
        return json(work);
      }
      if (url.endsWith('/api/account')) return json(await removeAccount(sql, user));
      if (url.endsWith('/api/alerts')) return json(await planAlerts(sql, user, input));
      if (url.endsWith('/api/files')) return json(await handParcel(sql, user, input));
      if (url.endsWith('/api/devices')) return json(await saveDevice(sql, user, input));
      return json(await synchronizeAccount(sql, user, input));
    },
  });
  return { account, store, seen, auth, apple, control, sell: (next: unknown) => (plan = next) };
}

const chosen = 'river-lamp-42';

test('a code from an email signs the phone in, after a wrong one and not too often', async () => {
  const { db, sql } = await service();
  const { account, auth } = phone(sql);
  await assert.rejects(account.email('ola'), { status: 400 });
  auth.mailBroken = true;
  await assert.rejects(account.email('ola@example.com'), /The email could not be sent/);
  auth.mailBroken = false;
  assert.equal((await account.email('ola@example.com')).mail?.email, 'ola@example.com');
  await assert.rejects(account.email('ola@example.com'), { status: 429 });
  await assert.rejects(account.otp('000000', chosen), /wrong or has expired/);
  assert.equal((await account.status()).error, 'That code is wrong or has expired.');
  auth.limited = true;
  await assert.rejects(account.otp(auth.codeFor('ola@example.com'), chosen), /Wait 42 seconds/);
  auth.limited = false;
  const signed = await account.otp(auth.codeFor('ola@example.com'), chosen);
  assert.deepEqual([signed.state, signed.mail, signed.error], ['on', undefined, '']);
  await account.step('leave');
  await assert.rejects(
    account.password('ola@example.com', 'wrong'),
    /email or the password is wrong/,
  );
  assert.equal((await account.password('ola@example.com', chosen)).state, 'on');
  await account.step('leave');
  assert.equal(auth.sessionsOf('ola'), 0);
  await db.close();
});

test('Apple signs the phone in with a token made for this one attempt', async () => {
  const { db, sql } = await service();
  const { account, auth, apple, seen } = phone(sql);
  apple.answer = () => undefined;
  assert.deepEqual([(await account.step('apple')).state, seen.length], ['off', 0]);
  apple.answer = () => 'ola:of-another-attempt';
  await assert.rejects(account.step('apple'), /Signing in with Apple did not work/);
  assert.equal((await account.status()).state, 'off');
  apple.answer = (nonce) => 'ola:' + nonce;
  const signed = await account.step('apple');
  assert.deepEqual([signed.state, signed.error], ['on', '']);
  assert.equal(auth.sessionsOf('ola'), 1);
  await db.close();
});

test('while the email sign-in is off the phone refuses it and asks nobody', async () => {
  const { db, sql } = await service();
  const { account, seen } = phone(sql, false);
  await assert.rejects(account.email('ola@example.com'), { status: 404 });
  await assert.rejects(account.otp('123456', chosen), { status: 404 });
  assert.equal(seen.length, 0);
  await db.close();
});

test('a closed browser leaves the phone signed out without a complaint', async () => {
  const store = memory();
  const account = createAccount({
    emailSignIn: true,
    redirectUri: 'maxelle://sign-in',
    ...store,
    random: (size) => randomBytes(size),
    authorize: () => Promise.resolve(undefined),
    request: () => Promise.reject(new Error('offline')),
  });
  assert.equal((await account.step('github')).state, 'off');
  assert.equal((await account.status()).error, '');
  await assert.rejects(account.email('ola@example.com'), /Check your connection/);
});

test('a desktop reads what the phone synced, and the phone reads its changes', async () => {
  const { db, sql } = await service();
  const { account, seen } = phone(sql);
  assert.deepEqual(await account.step('google'), {
    state: 'on',
    label: 'ola@example.com',
    error: '',
    keys: false,
    plan: 'basic',
  });
  const code = await account.reveal();

  const reminderAt = new Date(Date.now() + 86_400_000).toISOString();
  const onPhone = addTask(createWorkspace(), {
    id: 't1',
    title: 'Water the plants',
    reminderAt,
  });
  const real = Object.getOwnPropertyDescriptor(globalThis, 'crypto')!;
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
  try {
    installCrypto(globalThis, {
      getRandomValues: (array) => webcrypto.getRandomValues(array),
      randomUUID,
    });
    const { ticket } = await account.sync(onPhone);
    await account.keep(ticket);
  } finally {
    Object.defineProperty(globalThis, 'crypto', real);
  }

  const keys = await openKeys(code);
  const send = (request: unknown) => synchronizeAccount(sql, 'user_1', request);
  const desktop = await synchronize(createWorkspace(), freshState(), keys, send);
  assert.equal(desktop.workspace.tasks[0]?.title, 'Water the plants');
  assert.equal((await db.query('select id from maxelle.alerts')).rows.length, 1);

  const next: Workspace = addTask(desktop.workspace, { id: 't2', title: 'Call the vet' });
  await synchronize(next, desktop.state, keys, send);
  const back = await account.sync(onPhone);
  assert.deepEqual(back.workspace?.tasks.map((task) => task.id).sort(), ['t1', 't2']);

  const stored = JSON.stringify((await db.query('select * from maxelle.records')).rows);
  assert.doesNotMatch(stored, /Water the plants|Call the vet/);
  assert.doesNotMatch(seen.map(({ body }) => body).join(), new RegExp(code));
  await db.close();
});

test('a second phone needs the code, and a typing mistake is named', async () => {
  const { db, sql } = await service();
  const first = phone(sql).account;
  await first.step('google');
  const code = await first.reveal();
  const sent = await first.sync(createWorkspace());
  await first.keep(sent.ticket);

  const second = phone(sql).account;
  assert.equal((await second.step('google')).state, 'code');
  await assert.rejects(second.enter('AAAAA-BBBBB'), /typing mistake/);
  assert.equal((await second.enter(code.toLowerCase())).state, 'on');
  assert.equal((await second.step('leave')).state, 'off');
  assert.equal(await second.reveal(), '');
  await db.close();
});

test('API keys other devices share never reach the phone, and it does not delete them', async () => {
  const { sql } = await service();
  const { account, seen } = phone(sql);
  await account.step('google');
  const keys = await openKeys(await account.reveal());
  const secret = 'sk-ant-from-the-computer';
  const computer = (values: Record<string, string>) =>
    synchronize(
      createWorkspace(),
      freshState(),
      keys,
      (request) => synchronizeAccount(sql, 'user_1', JSON.parse(JSON.stringify(request))),
      { names: ['openai', 'anthropic'], values },
    );
  await computer({ anthropic: secret });
  for (let round = 0; round < 2; round++) {
    const answer = await account.sync(createWorkspace());
    assert.doesNotMatch(JSON.stringify(answer), /sk-ant/);
    await account.keep(answer.ticket);
  }
  assert.equal((await computer({})).vault.anthropic, secret);
  assert.ok(!seen.some(({ body }) => /sk-ant/.test(body)));
});

test('takes a file the computer left, once', async () => {
  const { db, sql } = await service();
  const { account } = phone(sql);
  await account.step('google');
  const keys = await openKeys(await account.reveal());
  await account.keep((await account.sync(createWorkspace())).ticket);
  const id = randomUUID();
  const data = randomBytes(3_000_000).toString('base64');
  const parts = await sendParcel(keys, (request) => handParcel(sql, 'user_1', request), id, data);
  assert.equal(await account.takeFile(id, parts), data);
  assert.equal(await account.takeFile(id, parts), undefined);
  await db.close();
});

test('registers for pushes once for the same token and reminders', async () => {
  const { db, sql } = await service();
  const { account, seen } = phone(sql);
  await account.step('google');
  await account.keep((await account.sync(createWorkspace())).ticket);
  const posts = () => seen.filter(({ url }) => url.endsWith('/api/devices')).length;
  const token = 'ExponentPushToken[abc]';
  await account.register(token, ['task:t1:x']);
  await account.register(token, ['task:t1:x']);
  assert.equal(posts(), 1);
  await account.register(token, []);
  await account.register('ExponentPushToken[def]', []);
  assert.equal(posts(), 3);
  await account.unregister();
  await account.register('ExponentPushToken[def]', []);
  assert.equal(posts(), 4);
  const { rows } = await db.query<{ push: { token: string } }>('select push from maxelle.devices');
  assert.deepEqual(
    rows.map(({ push }) => push.token),
    ['ExponentPushToken[def]'],
  );
  await db.close();
});

test('asks for the kinds of news it wants, and reads what a push was about', async () => {
  const { db, sql } = await service();
  const { account } = phone(sql);
  await account.step('google');
  await account.keep((await account.sync(createWorkspace())).ticket);
  const keys = await openKeys(await account.reveal());
  await account.register('ExponentPushToken[abc]', [], { reminders: false, kinds: ['waiting'] });
  const { rows } = await db.query<{ push: { want: string[]; reminders: boolean } }>(
    'select push from maxelle.devices',
  );
  assert.deepEqual(rows[0]!.push.want, [await keys.name('notice:waiting')]);
  assert.equal(rows[0]!.push.reminders, false);
  const id = await keys.name('notice:m1');
  const sealed = await keys.seal(id, { kind: 'waiting', recordId: 'r' });
  assert.deepEqual(await account.readPush(id, sealed), { kind: 'waiting', recordId: 'r' });
  await assert.rejects(account.readPush('other', sealed));
  await db.close();
});

test('a plan changed on the service stays until a refresh asks again', async () => {
  const { db, sql } = await service();
  const { account, seen, sell } = phone(sql);
  sell('basic');
  await account.step('google');
  const real = Object.getOwnPropertyDescriptor(globalThis, 'crypto')!;
  Object.defineProperty(globalThis, 'crypto', { configurable: true, value: undefined });
  try {
    installCrypto(globalThis, {
      getRandomValues: (array) => webcrypto.getRandomValues(array),
      randomUUID,
    });
    await account.keep((await account.sync(createWorkspace())).ticket);
    assert.equal((await account.status()).plan, 'basic');
    sell('ultimate');
    const asked = () => seen.filter(({ url }) => url.endsWith('/api/account')).length;
    const before = asked();
    await account.keep((await account.sync(createWorkspace())).ticket);
    assert.equal(asked(), before);
    assert.equal((await account.status()).plan, 'basic');
    assert.equal((await account.refresh()).plan, 'ultimate');
    assert.equal(asked(), before + 1);
  } finally {
    Object.defineProperty(globalThis, 'crypto', real);
  }
  await db.close();
});

test('the phone wakes the cloud only while the person lets it work', async () => {
  const { db, sql } = await service();
  const { account, seen } = phone(sql);
  await account.step('google');
  const asked = () =>
    seen
      .filter(({ url }) => url.endsWith('/api/worker'))
      .map(({ body }) => JSON.parse(body) as { step: string; code?: string });
  await account.wake();
  assert.deepEqual(asked(), []);
  assert.equal((await account.step('work-on')).work?.on, true);
  assert.equal(asked()[0]!.code, await account.reveal());
  // A sync must not make the phone forget it, or it would never wake the cloud again.
  assert.equal((await account.sync(createWorkspace())).work?.on, true);
  await account.wake();
  assert.equal((await account.step('work-off')).work?.on, false);
  await account.wake();
  assert.deepEqual(
    asked().map(({ step }) => step),
    ['on', 'wake', 'off'],
  );
  await db.close();
});

async function until(condition: () => boolean): Promise<void> {
  const end = performance.now() + 5000;
  while (performance.now() < end) {
    if (condition()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error('The expected request did not start.');
}

async function heldPhone() {
  const { db, sql } = await service();
  const here = phone(sql);
  here.sell('ultimate');
  here.control.billing = { open: true, subscribed: true, credits: 10 };
  await here.account.step('google');
  await here.account.step('work-on');
  await here.account.refresh();
  const asked = () => here.seen.filter(({ url }) => url.endsWith('/api/account')).length;
  return { ...here, db, asked };
}

for (const ending of ['leave', 'erase'] as const) {
  test('the phone writes nothing of the account back after ' + ending, async () => {
    const { account, store, control, db } = await heldPhone();
    control.hold = 1;
    const pending = account.refresh();
    await until(() => control.held.length === 1);
    await account.step(ending);
    control.held[0]!();
    assert.equal((await pending).state, 'off');
    for (const name of ['session', 'plan', 'billing', 'work'])
      assert.equal(store.data.has('account.' + name), false, name);
    await db.close();
  });
}

test('signing out on the phone waits for a plan being saved and then removes it', async () => {
  const { account, store, sell, db } = await heldPhone();
  const set = store.secrets.set;
  let release: (() => void) | undefined;
  store.secrets.set = async (name, value) => {
    if (name === 'account.plan') {
      await new Promise<void>((resolve) => (release = resolve));
      store.secrets.set = set;
    }
    await set(name, value);
  };
  sell('premium');
  const pending = account.refresh();
  await until(() => release !== undefined);
  const leaving = account.step('leave');
  await new Promise((resolve) => setImmediate(resolve));
  release!();
  await Promise.all([pending, leaving]);
  assert.equal((await account.status()).state, 'off');
  for (const name of ['session', 'plan', 'billing', 'work'])
    assert.equal(store.data.has('account.' + name), false, name);
  await db.close();
});

test('a late refresh on the phone leaves the next account as it is', async () => {
  const { account, store, control, sell, db } = await heldPhone();
  control.hold = 1;
  const pending = account.refresh();
  await until(() => control.held.length === 1);
  // An expired session leaves the data of its account behind without being shown.
  store.data.delete('account.session');
  control.user = 'user_2';
  sell('premium');
  control.billing = undefined;
  await account.step('google');
  const before = await account.status();
  control.held[0]!();
  await pending;
  assert.deepEqual(await account.status(), before);
  assert.equal(before.plan, 'premium');
  assert.equal(before.billing, undefined);
  assert.equal(before.work, undefined);
  await db.close();
});

for (const newerFirst of [true, false]) {
  test(
    'only the newest refresh decides the plan of the phone when the newer answer comes ' +
      (newerFirst ? 'first' : 'last'),
    async (t) => {
      const { account, control, sell, db, asked } = await heldPhone();
      sell('basic');
      const now = Date.now();
      t.mock.method(Date, 'now', () => now + 61 * 60_000);
      const before = asked();
      control.hold = 2;
      const background = account.sync(createWorkspace());
      await until(() => control.held.length === 1);
      sell('ultimate');
      control.billing = { open: true, subscribed: true, credits: 99 };
      const first = account.refresh();
      const second = account.refresh();
      await until(() => control.held.length === 2);
      assert.equal(asked(), before + 2);
      for (const index of newerFirst ? [1, 0] : [0, 1]) {
        control.held[index]!();
        await new Promise((resolve) => setImmediate(resolve));
      }
      const [synced] = await Promise.all([background, first, second]);
      assert.equal(synced.plan, 'ultimate');
      const shown = await account.status();
      assert.equal(shown.plan, 'ultimate');
      assert.equal(shown.billing?.credits, 99);
      assert.equal((await account.sync(createWorkspace())).plan, 'ultimate');
      assert.equal(asked(), before + 2);
      await db.close();
    },
  );
}

test('a late refresh on the phone does not undo a change of cloud work', async () => {
  const { account, control, db } = await heldPhone();
  control.hold = 1;
  const pending = account.refresh();
  await until(() => control.held.length === 1);
  await account.step('work-off');
  control.held[0]!();
  await pending;
  assert.equal((await account.status()).work?.on, false);
  await db.close();
});

test('offline refreshes on the phone keep the last known plan, and syncing still goes on', async (t) => {
  const { account, control, sell, db, asked } = await heldPhone();
  const before = await account.status();
  control.offline = true;
  sell('basic');
  assert.deepEqual(await account.refresh(), before);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 61 * 60_000);
  const count = asked();
  const synced = await account.sync(createWorkspace());
  assert.equal(asked(), count + 1);
  assert.equal(synced.plan, 'ultimate');
  assert.deepEqual(await account.status(), before);
  control.offline = false;
  assert.equal((await account.refresh()).plan, 'basic');
  await db.close();
});

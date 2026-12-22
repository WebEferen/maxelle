import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  accountEnvironment,
  createAccounts,
  decodeLimits,
  trustedSignIn,
  type AccountHost,
} from './accounts.js';

// Stands in for `codex app-server`: the state lives in a file, the sign-in ends when told to.
const codex = `
const fs = require('node:fs');
const [state, url] = process.argv.slice(1);
const send = (value) => console.log(JSON.stringify(value));
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: {} });
  if (method === 'account/read')
    send({ id, result: { account: fs.existsSync(state) ? { type: 'chatgpt', planType: 'plus', email: 'secret@example.com' } : null } });
  if (method === 'account/logout') { fs.rmSync(state, { force: true }); send({ id, result: {} }); }
  if (method === 'account/login/start') {
    send({ id, result: { loginId: 'x', authUrl: url } });
    const wait = setInterval(() => {
      if (!fs.existsSync(state)) return;
      clearInterval(wait);
      send({ method: 'account/login/completed', params: { success: true } });
    }, 10);
  }
});`;
const claude = `
const fs = require('node:fs');
const [state, method, , command] = process.argv.slice(1);
if (command === 'login') fs.writeFileSync(state, '1');
if (command === 'logout') fs.rmSync(state, { force: true });
if (command === 'status') {
  const loggedIn = fs.existsSync(state);
  console.log(JSON.stringify({ loggedIn, authMethod: loggedIn ? method : 'none' }));
}`;

async function setup(
  t: TestContext,
  { url = 'https://auth.openai.com/oauth/authorize?x=1', method = 'console' } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'maxelle-accounts-'));
  const directory = join(root, 'accounts');
  const state = { codex: join(root, 'codex-state'), claude: join(root, 'claude-state') };
  const opened: string[] = [];
  const started: string[] = [];
  const host: AccountHost = {
    start(provider, args) {
      started.push([provider, ...args].join(' '));
      const script =
        provider === 'codex-sdk'
          ? ['-e', codex, state.codex, url]
          : ['-e', claude, state.claude, method, ...args];
      return spawn(process.execPath, script, { stdio: 'pipe' });
    },
    openUrl: (value) => void opened.push(value),
  };
  const accounts = createAccounts(directory, host);
  t.after(async () => {
    accounts.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const settled = async (provider: 'codex-sdk' | 'claude-sdk') => {
    for (;;) {
      const status = (await accounts.statuses())[provider];
      if (status.state !== 'signing-in') return status;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  return { accounts, directory, state, opened, started, settled };
}

test('nothing starts before the person asks to sign in', async (t) => {
  const { accounts, started } = await setup(t);
  assert.equal((await accounts.statuses())['codex-sdk'].state, 'signed-out');
  assert.equal(await accounts.profile('claude-sdk'), undefined);
  assert.deepEqual(started, []);
});

test('ChatGPT sign-in opens the vendor page, reports the plan only, and signs out', async (t) => {
  const { accounts, directory, state, opened, settled } = await setup(t);
  await accounts.login('codex-sdk');
  await accounts.login('codex-sdk');
  assert.equal((await accounts.statuses())['codex-sdk'].state, 'signing-in');
  assert.equal(opened.length, 1);
  await writeFile(state.codex, '');
  assert.deepEqual(await settled('codex-sdk'), {
    state: 'signed-in',
    label: 'ChatGPT plus',
    error: '',
  });
  assert.equal(await accounts.profile('codex-sdk'), join(directory, 'codex'));
  await accounts.logout('codex-sdk');
  assert.equal(await accounts.profile('codex-sdk'), undefined);
});

test('a cancelled sign-in stays signed out and can start again', async (t) => {
  const { accounts, state, opened, settled } = await setup(t);
  await accounts.login('codex-sdk');
  await accounts.cancel('codex-sdk');
  assert.equal((await accounts.statuses())['codex-sdk'].state, 'signed-out');
  await accounts.login('codex-sdk');
  await writeFile(state.codex, '');
  assert.equal((await settled('codex-sdk')).state, 'signed-in');
  assert.equal(opened.length, 2);
});

test('an unexpected sign-in address is never opened', async (t) => {
  const { accounts, opened } = await setup(t, { url: 'https://auth.openai.com.evil.test/' });
  await assert.rejects(accounts.login('codex-sdk'));
  assert.deepEqual(opened, []);
  assert.ok((await accounts.statuses())['codex-sdk'].error);
  for (const bad of ['http://auth.openai.com/', 'https://x@auth.openai.com/', 'file:///etc', null])
    assert.throws(() => trustedSignIn(bad));
});

test('Claude signs in through the Console and refuses a Claude plan', async (t) => {
  const ok = await setup(t);
  await ok.accounts.login('claude-sdk');
  assert.equal((await ok.settled('claude-sdk')).label, 'Claude Console');
  assert.ok(ok.started.includes('claude-sdk auth login --console'));
  const plan = await setup(t, { method: 'claude.ai' });
  await plan.accounts.login('claude-sdk');
  const status = await plan.settled('claude-sdk');
  assert.equal(status.state, 'signed-out');
  assert.match(status.error, /Claude Console/);
  assert.equal(await plan.accounts.profile('claude-sdk'), undefined);
});

test('a finished Codex turn leaves the credentials and nothing else', async (t) => {
  const { accounts, directory } = await setup(t);
  const home = join(directory, 'codex');
  await mkdir(join(home, 'sessions'), { recursive: true });
  await writeFile(join(home, 'auth.json'), '{}');
  let release = () => {};
  const slow = accounts.withCodex(() => new Promise<void>((resolve) => (release = resolve)));
  await accounts.withCodex(async () => {});
  assert.ok((await readdir(home)).includes('sessions'), 'another turn is still running');
  release();
  await slow;
  assert.deepEqual(await readdir(home), ['auth.json']);
});

test('unrelated credentials never reach the vendor CLI', () => {
  process.env.OPENAI_API_KEY = 'secret';
  try {
    assert.ok(!('OPENAI_API_KEY' in accountEnvironment({})));
  } finally {
    delete process.env.OPENAI_API_KEY;
  }
});

test('plan limits keep the share and the reset time, and nothing about the account', async (t) => {
  const window = { usedPercent: 100, windowDurationMins: 10080, resetsAt: 1798324382 };
  const read = { rateLimits: { primary: window, secondary: null }, accountId: 'secret' };
  assert.deepEqual(decodeLimits(read), {
    reached: false,
    windows: [{ used: 100, minutes: 10080, resetsAt: '2026-12-26T22:33:02.000Z' }],
  });
  for (const bad of [null, {}, { rateLimits: { primary: { usedPercent: '1' } } }])
    assert.equal(decodeLimits(bad), undefined);
  const { accounts, started } = await setup(t);
  assert.equal(await accounts.limits(), undefined);
  assert.deepEqual(started, [], 'nobody is signed in, so nothing is asked');
});

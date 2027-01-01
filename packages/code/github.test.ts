import assert from 'node:assert/strict';
import { chmod, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { openVault } from '../integrations/vault.js';
import { folder, write } from './fixtures.js';
import { createGitHub } from './github.js';

const skip = process.platform === 'win32';
const token = 'github_pat_11ABCDEF0123456789secret';

const api: Record<string, { body: unknown; link?: string }> = {
  '/user': { body: { login: 'tess' } },
  '/user/repos?sort=pushed&per_page=100': {
    body: [{ full_name: 'tess/app', private: true, description: null, pushed_at: '2027-01-01' }],
  },
  '/repos/tess/app/issues?state=open&per_page=100': {
    body: [
      { number: 1, title: 'Bug', user: { login: 'a' }, labels: [{ name: 'x' }], comments: 2 },
      { number: 2, title: 'A pull', user: { login: 'a' }, pull_request: {} },
    ],
  },
  '/repos/tess/app/pulls?state=open&per_page=50': {
    link: '<https://api.github.com/next>; rel="next"',
    body: [
      {
        number: 2,
        title: 'A pull',
        user: { login: 'a' },
        draft: true,
        head: { ref: 'topic', repo: { full_name: 'other/app' } },
        base: { ref: 'main', repo: { full_name: 'tess/app' } },
      },
    ],
  },
  '/repos/tess/app/actions/runs?per_page=20': {
    body: {
      workflow_runs: [
        { id: 7, name: 'CI', head_branch: 'main', status: 'completed', conclusion: 'success' },
      ],
    },
  },
  '/repos/tess/app/issues/2': {
    body: {
      number: 2,
      title: 'A pull',
      user: { login: 'a' },
      state: 'closed',
      pull_request: { merged_at: '2027-01-01' },
      body: 'b'.repeat(30_000),
      comments: 110,
    },
  },
  '/repos/tess/app/issues/2/comments?per_page=100&page=2': {
    body: Array.from({ length: 10 }, (_, i) => ({ body: `late ${i}`, user: { login: 'c' } })),
  },
  '/repos/tess/app/issues/2/comments?per_page=100&page=1': {
    body: Array.from({ length: 100 }, (_, i) => ({ body: `early ${i}`, user: { login: 'c' } })),
  },
};

const script = (code: string) => `#!${process.execPath}\n${code}`;

/** Answers like gh, from files beside it, and notes every call. */
const gh = script(`
const fs = require('fs');
const path = require('path');
const here = __dirname;
const args = process.argv.slice(2);
fs.appendFileSync(path.join(here, 'calls'), args.join(' ') + '\\n');
const signed = fs.existsSync(path.join(here, 'signed'));
if (args[0] === '--version') console.log('gh version 2.91.0');
else if (args[1] === 'status') {
  if (!signed) process.exit(1);
  console.log('  Logged in to github.com account tess (' + fs.readFileSync(path.join(here, 'signed'), 'utf8') + ')');
} else if (args[1] === 'login') {
  process.stderr.write('! First copy your one-time code: AB12-CD34\\n');
  setInterval(() => {
    if (fs.existsSync(path.join(here, 'confirm'))) {
      fs.writeFileSync(path.join(here, 'signed'), 'keyring');
      process.exit(0);
    }
  }, 20);
} else {
  const api = JSON.parse(fs.readFileSync(path.join(here, 'api.json'), 'utf8'));
  const found = api[args.at(-1)];
  const offline = fs.existsSync(path.join(here, 'offline'));
  if (offline) process.exit(1);
  const etag = '"' + args.at(-1) + '"';
  const status = !found ? 404 : args.includes('If-None-Match: ' + etag) ? 304 : 200;
  process.stdout.write('HTTP/2.0 ' + status + ' X\\r\\nEtag: ' + etag + '\\r\\n' + (found && found.link ? 'Link: ' + found.link + '\\r\\n' : '') + '\\r\\n');
  if (status === 200) process.stdout.write(JSON.stringify(found.body));
  if (status !== 200) process.exit(1);
}
`);

async function setup(t: TestContext, { signed = '' } = {}) {
  const bin = await folder(t, {
    gh,
    'api.json': JSON.stringify(api),
    ...(signed ? { signed } : {}),
  });
  await chmod(join(bin, 'gh'), 0o755);
  const dir = await folder(t);
  const asked: { url: string; headers: Record<string, string> }[] = [];
  const net = { down: false };
  const answer = (async (input: URL, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    asked.push({ url: input.href, headers });
    if (net.down) throw new Error(`no network for ${headers.Authorization}`);
    const key = input.pathname + input.search;
    const found = api[key];
    if (headers.Authorization !== `Bearer ${token}`) return new Response('{}', { status: 401 });
    if (!found) return new Response('{}', { status: 404 });
    const etag = `"${key}"`;
    const out = { etag, ...(found.link ? { link: found.link } : {}) };
    if (headers['If-None-Match'] === etag) return new Response(null, { status: 304, headers: out });
    return new Response(JSON.stringify(found.body), { status: 200, headers: out });
  }) as typeof fetch;
  const github = createGitHub({
    dir,
    vault: openVault(undefined as never),
    fetch: answer,
    programs: [bin],
  });
  t.after(() => github.close());
  return { github, bin, dir, asked, net };
}

async function everything(root: string): Promise<string> {
  let all = '';
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true }))
    if (entry.isFile()) all += await readFile(join(entry.parentPath, entry.name), 'utf8');
  return all;
}

for (const way of ['gh', 'token'] as const)
  test(`board, item and repositories through ${way}`, { skip }, async (t) => {
    const { github, bin, dir, asked, net } = await setup(
      t,
      way === 'gh' ? { signed: 'keyring' } : {},
    );
    if (way === 'token') await github.addToken(token);
    const now = await github.setup();
    assert.equal(now.using, way);
    assert.equal(now.git.found, true);
    assert.equal(now.gh.version, '2.91.0');
    assert.equal(now.gh.plain, false);
    assert.equal(now.token, way === 'token' ? 'tess' : '');
    assert.equal((await github.repos()).repos[0].repo, 'tess/app');

    const board = await github.board('tess/app', false);
    assert.deepEqual(
      board.issues.map((issue) => issue.number),
      [1],
    );
    assert.deepEqual(board.issues[0].labels, ['x']);
    assert.equal(board.pulls[0].fork, true);
    assert.deepEqual(board.more, { issues: false, pulls: true });
    assert.equal(board.runs[0].state, 'passed');

    const calls = async () =>
      way === 'gh' ? await readFile(join(bin, 'calls'), 'utf8') : JSON.stringify(asked);
    const before = await calls();
    assert.deepEqual(await github.board('tess/app', false), board);
    assert.equal(await calls(), before);

    const again = await github.board('tess/app', true);
    assert.match((await calls()).slice(before.length - 1), /If-None-Match/);
    assert.deepEqual({ ...again, at: board.at }, board);

    net.down = true;
    await write(bin, { offline: '' });
    const old = await github.board('tess/app', true);
    assert.equal(old.issues.length, 1);
    assert.ok(old.problem);
    assert.doesNotMatch(JSON.stringify(old), /secret/);
    net.down = false;
    await import('node:fs/promises').then(({ rm }) => rm(join(bin, 'offline')));

    const item = await github.item('tess/app', 2);
    assert.equal(item.kind, 'pull');
    assert.equal(item.state, 'merged');
    assert.equal(item.body.length, 20_000);
    assert.equal(item.comments.length, 30);
    assert.equal(item.comments[0].body, 'early 80');
    assert.equal(item.comments[29].body, 'late 9');
    assert.equal(item.cut, true);
    await assert.rejects(github.board('tess/none', false), /no repository/);

    assert.doesNotMatch(await everything(dir), /secret/);
    assert.doesNotMatch(JSON.stringify([now, board, item]), /secret/);
    if (way === 'gh') {
      assert.doesNotMatch(await calls(), /auth token|show-token/);
      assert.match(await calls(), /api --include --method GET/);
    }
  });

test('a plain sign-in file is told apart', { skip }, async (t) => {
  const { github } = await setup(t, { signed: '/home/t/.config/gh/hosts.yml' });
  assert.equal((await github.setup()).gh.plain, true);
});

test('a token that is refused is not kept, and removing one forgets it', { skip }, async (t) => {
  const { github, net } = await setup(t);
  await assert.rejects(github.addToken('wrong'), /does not accept/);
  net.down = true;
  await assert.rejects(github.addToken(token), (error: Error) => !error.message.includes('secret'));
  net.down = false;
  assert.equal((await github.setup()).using, '');
  await assert.rejects(github.repos(), /Connect GitHub first/);
  await github.addToken(token);
  const access = await github.cloneAccess();
  assert.equal(access.env.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader');
  assert.doesNotMatch(access.args.join(' '), /secret|Authorization/);
  assert.equal((await github.removeToken()).using, '');
});

test('redirects never take the token elsewhere', async (t) => {
  const asked: string[] = [];
  const github = createGitHub({
    dir: await folder(t),
    vault: openVault(undefined as never),
    programs: [],
    fetch: (async (input: URL) => {
      asked.push(input.href);
      return new Response(null, { status: 302, headers: { location: 'https://evil.test/user' } });
    }) as typeof fetch,
  });
  await assert.rejects(github.addToken(token), /did not answer/);
  assert.deepEqual(asked, ['https://api.github.com/user']);
});

test('signing in shows the code until GitHub confirms it', { skip }, async (t) => {
  const { github, bin } = await setup(t);
  const started = await github.login();
  assert.deepEqual(started.login, { code: 'AB12-CD34', url: 'https://github.com/login/device' });
  const stopped = await github.cancel();
  assert.equal(stopped.login, undefined);
  assert.equal(stopped.problem, undefined);
  assert.ok((await github.login()).login);
  await write(bin, { confirm: '' });
  for (;;) {
    const now = await github.setup();
    if (now.gh.account) {
      assert.equal(now.using, 'gh');
      assert.equal(now.login, undefined);
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const access = await github.cloneAccess();
  assert.ok(access.args.at(-1)?.endsWith(`!'${join(bin, 'gh')}' auth git-credential`));
});

test('gh is installed with Homebrew only when it is missing', { skip }, async (t) => {
  const bin = await folder(t, {
    brew: script(`process.exit(1);`),
  });
  await chmod(join(bin, 'brew'), 0o755);
  const github = createGitHub({
    dir: await folder(t),
    vault: openVault(undefined as never),
    programs: [bin],
  });
  t.after(() => github.close());
  const first = await github.install();
  assert.equal(first.brew, true);
  assert.equal(first.installing, true);
  for (;;) {
    const now = await github.setup();
    if (!now.installing) {
      assert.equal(now.problem, 'GitHub CLI could not be installed.');
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
});

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { openVault } from '../integrations/vault.js';
import type { ToolAccess } from '../providers/registry.js';
import { folder, git, repository, write } from './fixtures.js';
import { createFolders, type FolderReply, type FolderRun, type FolderView } from './folders.js';
import type { SessionWork } from './github-types.js';
import { createProjects } from './projects.js';
import { sandboxed } from './sandbox.js';
import type { CodeDiff } from './types.js';

const skip = process.platform === 'win32';
const token = 'github_pat_11ABCDEF0123456789secret';

interface Pull {
  number: number;
  html_url: string;
  state: string;
  draft: boolean;
  merged_at: string | null;
  head: string;
  asked: Record<string, unknown>;
}

const script = (code: string) => `#!${process.execPath}\n${code}`;

/** Answers like gh for the calls of a session, and notes every argument. */
const gh = script(`
const fs = require('fs');
const here = __dirname;
const args = process.argv.slice(2);
fs.appendFileSync(here + '/calls', JSON.stringify(args) + '\\n');
const say = (status, body) => {
  process.stdout.write('HTTP/2.0 ' + status + ' X\\r\\n\\r\\n' + JSON.stringify(body));
  process.exit(status < 300 ? 0 : 1);
};
if (args[0] === '--version') console.log('gh version 2.91.0');
else if (args[1] === 'status') console.log('  Logged in to github.com account tess (keyring)');
else if (args.includes('POST')) {
  fs.writeFileSync(here + '/sent', fs.readFileSync(0, 'utf8'));
  say(201, { number: 4, html_url: 'https://github.com/tess/app/pull/4', state: 'open' });
} else if (args.at(-1) === '/user') say(200, { login: 'tess', id: 7 });
else say(200, []);
`);

async function hashes(root: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath, entry.name);
    const about = await lstat(path);
    found[path.slice(root.length)] =
      `${about.mode} ` +
      (entry.isSymbolicLink()
        ? await readlink(path)
        : entry.isFile()
          ? createHash('sha256')
              .update(await readFile(path))
              .digest('hex')
          : '');
  }
  return found;
}

async function setup(
  t: TestContext,
  { program = false, named = true, sandbox = false, files = {} as Record<string, string> } = {},
) {
  const data = await folder(t);
  const remotes = await folder(t);
  const bare = join(remotes, 'tess', 'app.git');
  const seed = await folder(t, {
    'a.txt': 'one\n',
    'gone.txt': 'bye\n',
    'run.sh': 'echo\n',
    ...files,
  });
  git(seed, 'init', '-q', '-b', 'main');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-qm', 'start');
  git(remotes, 'clone', '-q', '--bare', seed, bare);

  const home = await folder(t);
  const person = join(home, 'app');
  git(home, 'clone', '-q', bare, person);
  git(person, 'remote', 'set-url', 'origin', 'git@github.com:tess/app.git');
  if (named) {
    git(person, 'config', 'user.name', 'Pat');
    git(person, 'config', 'user.email', 'pat@p.test');
  }

  const bin = await folder(t, { gh });
  await chmod(join(bin, 'gh'), 0o755);

  const pulls: Pull[] = [];
  const net = { failPost: 0, down: false };
  const answer = (async (input: URL, init: RequestInit) => {
    if (net.down) throw new Error(`no network for ${token}`);
    const path = input.pathname;
    if (path === '/user') return Response.json({ login: 'tess', id: 7 });
    if (init.method === 'POST') {
      if (net.failPost) return new Response('{}', { status: net.failPost });
      const asked = JSON.parse(init.body as string) as Record<string, unknown>;
      const number = pulls.length + 1;
      pulls.push({
        number,
        html_url: `https://github.com/tess/app/pull/${number}`,
        state: 'open',
        draft: asked.draft as boolean,
        merged_at: null,
        head: asked.head as string,
        asked,
      });
      return Response.json(pulls.at(-1), { status: 201 });
    }
    const one = /\/pulls\/(\d+)$/.exec(path);
    if (one) return Response.json(pulls[Number(one[1]) - 1]);
    const head = input.searchParams.get('head');
    if (head) return Response.json(pulls.filter((pull) => `tess:${pull.head}` === head));
    return Response.json(path.endsWith('/runs') ? { workflow_runs: [] } : []);
  }) as typeof fetch;

  type Agent = (call: ToolAccess['call'], input: string) => Promise<unknown>;
  let agent: Agent = async () => {};
  const offered: string[][] = [];
  const readers: { sent: string; says: string } = { sent: '', says: '' };
  const reply: FolderReply = async (input, tools, _signal, _text, _thought, onUsage) => {
    onUsage?.(1500);
    if (!tools) {
      readers.sent = JSON.stringify(input);
      return { text: readers.says };
    }
    offered.push(tools.list.map((tool) => tool.name));
    await agent(tools.call, JSON.stringify(input));
    return { text: 'Done.' };
  };
  const folders = createFolders({ dir: join(data, 'folders'), appData: data, reply, sandbox });
  const projects = createProjects({
    dir: join(data, 'code'),
    folders,
    vault: openVault(undefined as never),
    fetch: answer,
    programs: program ? [bin] : [],
    home,
    remote: remotes + '/',
  });
  t.after(async () => {
    await projects.close();
    await folders.close();
  });

  const act = <T = SessionWork>(step: string, body: Record<string, unknown> = {}) =>
    projects.act(step, body) as Promise<T>;
  if (!program) await act('token', { value: token });
  await act('folder', { project: 'p', path: person });

  const open = (room: string) => act<FolderView>('session', { project: 'p', room });
  const work = (room: string) => act('work', { project: 'p', room });
  const send = async (room: string, more: Record<string, unknown> = {}) =>
    act('publish', {
      project: 'p',
      room,
      title: 'Fix the thing',
      body: 'Because.',
      draft: false,
      risks: false,
      stamp: (await work(room)).stamp,
      ...more,
    });
  const at = (room: string) => folders.at(room)!;
  const start = async (room: string, next: Agent) => {
    agent = next;
    const { id } = (await folders.act('reply', {
      room,
      provider: 'ollama',
      model: 'm',
      messages: [{ role: 'user', content: 'Change it' }],
    })) as { id: string };
    const until = async () => {
      for (;;) {
        const run = (await folders.act('run', { id })) as FolderRun;
        if (run.state === 'done') return run;
        if (run.state === 'waiting')
          await folders.act('answer', { id, ask: run.ask!.id, answer: 'once' });
        else assert.equal(run.state, 'running', run.error);
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    return { id, until };
  };
  const says = async (room: string, next: Agent) => (await start(room, next)).until();
  const onRemote = (...args: string[]) => git(bare, ...args).trim();
  const branches = () =>
    onRemote('for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n');
  const state = () => readFile(join(data, 'code', 'sessions.json'), 'utf8');
  return {
    readers,
    data,
    bare,
    person,
    bin,
    pulls,
    net,
    offered,
    folders,
    projects,
    act,
    open,
    work,
    send,
    at,
    start,
    says,
    onRemote,
    branches,
    state,
  };
}

const edit = (from: string, to: string) => (call: ToolAccess['call']) =>
  call('replace_in_file', { path: 'a.txt', old: from, new: to });

test(
  'a session works in a checkout of main and leaves the person’s folder as it was',
  {
    skip,
  },
  async (t) => {
    const s = await setup(t);
    await write(s.person, { 'a.txt': 'unpushed\n' });
    git(s.person, 'commit', '-qam', 'mine only');
    await write(s.person, { 'a.txt': 'not committed\n', 'new.txt': 'mine\n' });
    await write(s.person, { 'node_modules/x/index.js': '1' });
    await write(join(s.person, '.git'), {
      'hooks/post-checkout': '#!/bin/sh\ntouch "$0.ran"\n',
    });
    await chmod(join(s.person, '.git', 'hooks', 'post-checkout'), 0o755);
    const before = await hashes(s.person);

    const view = await s.open('r1');
    assert.equal(view.folder!.name, 'app');
    assert.equal(view.folder!.auto, true);
    assert.deepEqual(view.folder!.providers, []);
    const path = s.at('r1');
    assert.ok(path.includes(join('code', 'sessions')));
    assert.equal(await readFile(join(path, 'a.txt'), 'utf8'), 'one\n');
    assert.equal(await readFile(join(path, 'node_modules/x/index.js'), 'utf8'), '1');
    assert.equal(existsSync(join(path, '.git', 'objects', 'info', 'alternates')), false);
    assert.equal(
      git(path, 'remote', 'get-url', 'origin').trim(),
      s.bare.replace(/tess\/app\.git$/, 'tess/app.git'),
    );
    assert.deepEqual((await s.work('r1')).files, []);
    await assert.rejects(s.send('r1'), /nothing new/);

    await s.says('r1', edit('one', 'two'));
    const work = await s.work('r1');
    assert.equal(work.separate, true);
    assert.equal(work.base, 'main');
    assert.equal(work.branch, '');
    assert.equal(work.unsent, true);
    assert.deepEqual(work.files, [
      {
        path: 'a.txt',
        kind: 'modified',
        added: 1,
        removed: 1,
        binary: false,
        secret: false,
        workflow: false,
      },
    ]);
    assert.equal(git(path, 'diff', '--cached', '--name-only'), '');

    const main = s.onRemote('rev-parse', 'main');
    const sent = await s.send('r1', { title: 'Zażółć: the thing!', draft: true });
    assert.match(sent.branch, /^maxelle\/zazolc-the-thing-[0-9a-f]{4}$/);
    assert.deepEqual(sent.pull, {
      number: 1,
      url: 'https://github.com/tess/app/pull/1',
      state: 'draft',
    });
    assert.equal(sent.unsent, false);
    assert.equal(s.onRemote('rev-parse', 'main'), main);
    assert.equal(
      s.onRemote('log', '-1', '--format=%an <%ae>|%cn|%B|%P', sent.branch),
      `Pat <pat@p.test>|Pat|Zażółć: the thing!\n|${main}`,
    );
    assert.equal(s.onRemote('show', `${sent.branch}:a.txt`), 'two');
    assert.deepEqual(s.pulls[0].asked, {
      title: 'Zażółć: the thing!',
      body: 'Because.',
      draft: true,
      head: sent.branch,
      base: 'main',
    });
    assert.deepEqual(await hashes(s.person), before);
  },
);

test('two sessions give two pull requests, each with its own changes', { skip }, async (t) => {
  const s = await setup(t, { named: false });
  await Promise.all([s.open('r1'), s.open('r2')]);
  await s.says('r1', edit('one', 'first'));
  await s.says('r2', (call) => call('create_file', { path: 'b.txt', content: 'second\n' }));
  const [one, two] = await Promise.all([s.send('r1'), s.send('r2')]);
  assert.notEqual(one.branch, two.branch);
  assert.equal(s.pulls.length, 2);
  const changed = (branch: string) => s.onRemote('diff', '--name-only', 'main', branch);
  assert.equal(changed(one.branch), 'a.txt');
  assert.equal(changed(two.branch), 'b.txt');
  assert.equal(
    s.onRemote('log', '-1', '--format=%an <%ae>', one.branch),
    'tess <7+tess@users.noreply.github.com>',
  );
});

test(
  'a later send adds a commit to the same pull request, until it is merged',
  {
    skip,
  },
  async (t) => {
    const s = await setup(t);
    await s.open('r1');
    await s.says('r1', edit('one', 'two'));
    const first = await s.send('r1');
    await assert.rejects(s.send('r1'), /nothing new/);
    await s.says('r1', edit('two', 'three'));
    assert.equal((await s.work('r1')).unsent, true);
    const second = await s.send('r1', { title: 'More' });
    assert.equal(second.branch, first.branch);
    assert.equal(s.pulls.length, 1);
    assert.equal(s.onRemote('rev-list', '--count', `main..${first.branch}`), '2');

    // Somebody else added to the branch.
    const other = await folder(t);
    git(other, 'clone', '-q', '-b', first.branch, s.bare, 'c');
    await write(join(other, 'c'), { 'theirs.txt': '' });
    git(join(other, 'c'), 'add', '-A');
    git(join(other, 'c'), 'commit', '-qm', 'theirs');
    git(join(other, 'c'), 'push', '-q');
    const theirs = s.onRemote('rev-parse', first.branch);
    await s.says('r1', edit('three', 'four'));
    await assert.rejects(s.send('r1'), /other changes/);
    assert.equal(s.onRemote('rev-parse', first.branch), theirs);

    s.pulls[0].merged_at = '2027-01-01';
    s.pulls[0].state = 'closed';
    await assert.rejects(s.send('r1'), /merged or closed/);
    assert.equal((await s.work('r1')).pull!.state, 'merged');
  },
);

test(
  'after a failed pull request call, sending again pushes nothing twice',
  {
    skip,
  },
  async (t) => {
    const s = await setup(t);
    await s.open('r1');
    await s.says('r1', edit('one', 'two'));
    s.net.failPost = 403;
    await assert.rejects(s.send('r1'), /on the branch maxelle\/.*may not open/);
    const branch = s.branches().find((name) => name !== 'main')!;
    const commit = s.onRemote('rev-parse', branch);
    const between = await s.work('r1');
    assert.equal(between.branch, branch);
    assert.equal(between.unsent, true);
    assert.equal(between.pull, undefined);
    s.net.failPost = 0;
    const sent = await s.send('r1');
    assert.equal(sent.pull!.number, 1);
    assert.equal(s.onRemote('rev-parse', branch), commit);
    assert.equal(s.branches().length, 2);
  },
);

test(
  'a lost answer after the pull request was made does not open a second one',
  {
    skip,
  },
  async (t) => {
    const s = await setup(t);
    await s.open('r1');
    await s.says('r1', edit('one', 'two'));
    s.net.failPost = 500;
    await assert.rejects(s.send('r1'), /did not open/);
    const branch = s.branches().find((name) => name !== 'main')!;
    s.pulls.push({
      number: 1,
      html_url: 'https://github.com/tess/app/pull/1',
      state: 'open',
      draft: false,
      merged_at: null,
      head: branch,
      asked: {},
    });
    assert.equal((await s.send('r1')).pull!.number, 1);
    assert.equal(s.pulls.length, 1);
  },
);

test('only what was seen is sent, and nothing while a reply is written', { skip }, async (t) => {
  const s = await setup(t);
  await s.open('r1');
  await s.says('r1', edit('one', 'two'));
  const { stamp } = await s.work('r1');
  await write(s.at('r1'), { 'a.txt': 'later\n' });
  await assert.rejects(s.send('r1', { stamp }), /different now/);
  assert.deepEqual(s.branches(), ['main']);

  let free = () => {};
  const held = new Promise<void>((resolve) => (free = resolve));
  const running = await s.start('r1', () => held);
  await assert.rejects(s.send('r1'), /still being written/);
  free();
  await running.until();
  assert.deepEqual(s.branches(), ['main']);
});

test('keys and workflow files go out only after a yes', { skip }, async (t) => {
  const s = await setup(t, { files: { 'old.js': "const password = 'kept-from-before1';\n" } });
  await s.open('r1');
  const path = s.at('r1');
  const secrets: Record<string, string> = {
    'pem.txt': '-----BEGIN RSA PRIVATE KEY-----\n',
    'aws.txt': 'id AKIAABCDEFGHIJKLMNOP\n',
    'gh.txt': `x ${token}\n`,
    'sk.txt': 'sk-proj-abcdefgh1234567890XYZ\n',
    'google.txt': `AIza${'a1'.repeat(18)}\n`,
    'set.js': "const apiKey = 'h7Gf3kLm9qPz';\n",
    'compose.yml': 'POSTGRES_PASSWORD: s3cretpass99\n',
  };
  const plain: Record<string, string> = {
    'doc.md': "password: 'your-password-here'\ntoken = process.env.TOKEN;\n",
    'ui.js': "const password = 'Enter your password';\nconst token = readToken(request);\n",
    'css.css': '.sk-fading-circle-container-wrapper {}\n',
  };
  await write(path, {
    ...secrets,
    ...plain,
    '.github/workflows/ci.yml': 'on: push\n',
    'old.js': "const password = 'kept-from-before1';\nmore\n",
    '.env': 'KEY=1\n',
    'node_modules/y/index.js': '',
  });
  const work = await s.work('r1');
  const flagged = (flag: 'secret' | 'workflow') =>
    work.files.filter((entry) => entry[flag]).map((entry) => entry.path);
  assert.deepEqual(flagged('secret'), Object.keys(secrets).sort());
  assert.deepEqual(flagged('workflow'), ['.github/workflows/ci.yml']);
  assert.ok(!work.files.some((entry) => entry.path === '.env' || /node_modules/.test(entry.path)));
  await assert.rejects(s.send('r1'), /Check these files first.*ci\.yml.*and 3 more/);
  assert.deepEqual(s.branches(), ['main']);
  const sent = await s.send('r1', { risks: true });
  assert.doesNotMatch(s.onRemote('ls-tree', '-r', '--name-only', sent.branch), /\.env|node_mod/);
});

test(
  'deleted, added, executable, binary and other names arrive as they are',
  {
    skip,
  },
  async (t) => {
    const s = await setup(t, { files: { dir: 'a file\n' } });
    await s.open('r1');
    const path = s.at('r1');
    await rm(join(path, 'gone.txt'));
    await rm(join(path, 'dir'));
    await chmod(join(path, 'run.sh'), 0o755);
    await write(path, {
      'dir/in.txt': 'x\n',
      'zażółć gęślą.txt': 'ł\n',
      ':(top) *.txt': 'magic\n',
    });
    await writeFile(join(path, 'bin.dat'), Buffer.from([0, 1, 2, 255]));
    await symlink('a.txt', join(path, 'link'));
    const work = await s.work('r1');
    assert.deepEqual(
      work.files.map((entry) => [entry.path, entry.kind, entry.binary]),
      [
        [':(top) *.txt', 'added', false],
        ['bin.dat', 'added', true],
        ['dir', 'deleted', false],
        ['dir/in.txt', 'added', false],
        ['gone.txt', 'deleted', false],
        ['link', 'added', false],
        ['run.sh', 'modified', false],
        ['zażółć gęślą.txt', 'added', false],
      ],
    );
    const diff = (file: string) => s.act<CodeDiff>('work-diff', { room: 'r1', path: file });
    assert.deepEqual((await diff('gone.txt')).lines[0], { kind: 'removed', text: 'bye' });
    assert.equal((await diff('zażółć gęślą.txt')).lines[0].text, 'ł');
    assert.equal((await diff(':(top) *.txt')).lines[0].text, 'magic');
    assert.equal((await diff('link')).lines[0].text, 'Link to a.txt');
    assert.equal((await diff('bin.dat')).binary, true);
    for (const bad of ['../x', '.git/config', '.env', 'a.txt', 'nothing', '/etc/hosts'])
      await assert.rejects(diff(bad), /not part of the changes/, bad);

    const sent = await s.send('r1');
    assert.equal(
      s.onRemote(
        '-c',
        'core.quotepath=false',
        'diff',
        '--name-status',
        '--no-renames',
        'main',
        sent.branch,
      ),
      [
        'A\t:(top) *.txt',
        'A\tbin.dat',
        'D\tdir',
        'A\tdir/in.txt',
        'D\tgone.txt',
        'A\tlink',
        'M\trun.sh',
        'A\tzażółć gęślą.txt',
      ].join('\n'),
    );
    assert.match(s.onRemote('ls-tree', sent.branch, 'run.sh'), /^100755/);
    assert.match(s.onRemote('ls-tree', sent.branch, 'link'), /^120000/);
  },
);

test('the agent suggests, and only a session has the tool for it', { skip }, async (t) => {
  const s = await setup(t);
  await s.open('r1');
  let told = '';
  await s.says('r1', async (call, input) => {
    told = input;
    assert.ok((await call('propose_pull_request', { title: ' ', body: 'x' })).failed);
    await call('propose_pull_request', {
      title: ` A\ntitle ${'x'.repeat(300)}`,
      body: ' Fixes #3 ',
    });
  });
  assert.match(told, /propose_pull_request.*Fixes #N/);
  assert.match(told, /Never commit or push/);
  assert.ok(s.offered[0].includes('propose_pull_request'));
  const { proposal } = await s.work('r1');
  assert.equal(proposal.title.length, 200);
  assert.equal(proposal.title.startsWith('A title x'), true);
  assert.equal(proposal.body, 'Fixes #3');
  assert.deepEqual(s.branches(), ['main']);

  await s.folders.act('folder', { room: 'mine', path: s.person });
  await s.says('mine', async (call) => {
    assert.ok((await call('propose_pull_request', { title: 'a', body: 'b' })).failed);
  });
  assert.equal(s.offered[1].includes('propose_pull_request'), false);
});

test('opening again keeps the work, and an older connection stays', { skip }, async (t) => {
  const s = await setup(t);
  await s.open('r1');
  await s.says('r1', edit('one', 'two'));
  const path = s.at('r1');
  await s.open('r1');
  assert.equal(s.at('r1'), path);
  assert.equal(await readFile(join(path, 'a.txt'), 'utf8'), 'two\n');

  await s.folders.act('folder', { room: 'old', path: s.person });
  assert.equal((await s.open('old')).folder!.auto, false);
  assert.equal(s.at('old'), s.person);
  assert.deepEqual(await s.work('old'), {
    separate: false,
    base: '',
    branch: '',
    files: [],
    stamp: '',
    unsent: false,
    used: { replies: 0, seconds: 0, tokens: 0 },
    proposal: { title: '', body: '' },
  });
  await assert.rejects(s.send('old'), /your own folder/);

  git(s.person, 'remote', 'remove', 'origin');
  await s.open('local');
  assert.equal(s.at('local'), s.person);
  // The project moved to another folder since this chat was opened.
  const moved = await repository(t, { 'a.txt': 'one\n' });
  await s.act('folder', { project: 'p', path: moved });
  await s.open('local');
  assert.equal(s.at('local'), moved);
});

test(
  'a second look gets the diff only, and counts for exactly these changes',
  { skip },
  async (t) => {
    const s = await setup(t);
    await s.open('r1');
    await s.says('r1', async (call) => {
      await edit('one', 'two')(call);
      await call('create_file', { path: 'keys.ts', content: `const t = '${token}';\n` });
      await call('propose_pull_request', { title: 'Two', body: 'Why' });
    });
    const look = async (more: Record<string, unknown> = {}) =>
      act('r1', { stamp: (await s.work('r1')).stamp, ...more });
    const act = (room: string, more: Record<string, unknown>) =>
      s.act('review', { project: 'p', room, by: 'Nova', provider: 'ollama', model: 'm', ...more });

    s.readers.says =
      'Here: {"findings":[{"path":"a.txt","line":1,"text":"Says two."},{"path":"/etc/passwd","text":"x"}]}';
    const { review, used } = await look();
    assert.deepEqual(review, {
      by: 'Nova',
      findings: [{ path: 'a.txt', line: 1, text: 'Says two.' }],
      unread: 1,
    });
    assert.equal(used.replies, 1);
    assert.equal(used.tokens, 1500);
    assert.match(s.readers.sent, /-one.*\+two/);
    assert.doesNotMatch(s.readers.sent, /github_pat_/);

    await assert.rejects(look({ stamp: 'old' }), /different now/);
    await assert.rejects(look({ provider: 'openai' }), /Allow this folder/);
    s.readers.says = 'Looks fine to me';
    await assert.rejects(look(), /could not be read/);

    await s.says('r1', edit('two', 'three'));
    assert.equal((await s.work('r1')).review, undefined);
  },
);

test('ending, removing the folder and forgetting leave nothing behind', { skip }, async (t) => {
  const s = await setup(t);
  const before = await hashes(s.person);
  for (const room of ['r1', 'r2', 'r3', 'r4']) await s.open(room);
  const paths = ['r1', 'r2', 'r3', 'r4'].map(s.at);

  let free = () => {};
  const held = new Promise<void>((resolve) => (free = resolve));
  await s.start('r1', () => held);
  const ended = s.act('session-end', { room: 'r1' });
  free();
  await ended;
  await s.folders.act('remove', { room: 'r2' });
  await s.folders.act('folder', { room: 'r3', path: s.person });
  assert.deepEqual(paths.map(existsSync), [false, false, false, true]);
  assert.equal(s.at('r1'), undefined);
  assert.equal(s.at('r3'), s.person);
  await s.act('forget', { project: 'p' });
  assert.equal(existsSync(paths[3]), false);
  assert.equal(s.at('r4'), undefined);
  assert.deepEqual(JSON.parse(await s.state()), { sessions: {} });
  assert.deepEqual(await hashes(s.person), before);
});

test('a reply stops when it goes over its token limit', { skip }, async (t) => {
  const s = await setup(t);
  await s.open('r1');
  const ask = async (most: number) => {
    const { id } = (await s.folders.act('reply', {
      room: 'r1',
      provider: 'ollama',
      model: 'm',
      messages: [{ role: 'user', content: 'Change it' }],
      most,
    })) as { id: string };
    for (;;) {
      const run = (await s.folders.act('run', { id })) as FolderRun;
      if (run.state !== 'running') return run;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  assert.equal((await ask(1500)).state, 'done');
  const stopped = await ask(1499);
  assert.equal(stopped.state, 'failed');
  assert.match(stopped.error!, /token limit/);
  assert.equal((await ask(0)).state, 'done');
});

test('without GitHub the last fetched main is used, or it says why not', { skip }, async (t) => {
  const s = await setup(t);
  await rm(s.bare, { recursive: true });
  await s.open('r1');
  assert.equal(await readFile(join(s.at('r1'), 'a.txt'), 'utf8'), 'one\n');
  git(s.person, 'update-ref', '-d', 'refs/remotes/origin/main');
  git(s.person, 'update-ref', '-d', 'refs/remotes/origin/HEAD');
  await assert.rejects(s.open('r2'), /could not be read from GitHub/);
  assert.equal(s.at('r2'), undefined);
});

test('the token stays out of the checkout, the state and the errors', { skip }, async (t) => {
  const s = await setup(t);
  await s.open('r1');
  await s.says('r1', edit('one', 'two'));
  // A server that says no, as GitHub does to an account without the right.
  const hook = join(s.bare, 'hooks', 'pre-receive');
  await mkdir(join(s.bare, 'hooks'), { recursive: true });
  await writeFile(hook, '#!/bin/sh\necho "Permission to tess/app.git denied" >&2\nexit 1\n');
  await chmod(hook, 0o755);
  const refused = await s.send('r1').catch((error: Error) => error);
  assert.match((refused as Error).message, /may not write/);
  assert.doesNotMatch((refused as Error).message, /tess\/app|secret|\//);
  await writeFile(
    hook,
    "#!/bin/sh\necho 'refusing to allow an OAuth App to create or update workflow `.github/workflows/a.yml` without `workflow` scope' >&2\nexit 1\n",
  );
  const workflows = await s.send('r1').catch((error: Error) => error);
  assert.match((workflows as Error).message, /may not change GitHub Actions/);
  await rm(hook);
  await s.send('r1');
  s.net.down = true;
  await s.says('r1', edit('two', 'three'));
  const failed = (await s.send('r1').catch((error: Error) => error)) as Error;
  assert.doesNotMatch(failed.message, /secret/);
  assert.equal((await s.work('r1')).pull!.state, 'open');
  for (const entry of await readdir(join(s.data, 'code'), {
    withFileTypes: true,
    recursive: true,
  }))
    if (entry.isFile() && entry.name !== 'vault')
      assert.doesNotMatch(
        await readFile(join(entry.parentPath, entry.name), 'utf8'),
        /github_pat_|extraheader|Authorization/,
        entry.name,
      );
});

test(
  'with gh the text of a pull request goes on its input, not in its arguments',
  {
    skip,
  },
  async (t) => {
    const s = await setup(t, { program: true });
    await s.open('r1');
    await s.says('r1', edit('one', 'two'));
    const sent = await s.send('r1', { body: 'only on stdin' });
    assert.equal(sent.pull!.number, 4);
    const calls = await readFile(join(s.bin, 'calls'), 'utf8');
    assert.match(calls, /"POST".*"--input","-","\/repos\/tess\/app\/pulls"/);
    assert.doesNotMatch(calls, /only on stdin|Fix the thing|github_pat_/);
    assert.equal(JSON.parse(await readFile(join(s.bin, 'sent'), 'utf8')).body, 'only on stdin');
  },
);

test('commands of a session run inside the sandbox', { skip: !sandboxed() }, async (t) => {
  const s = await setup(t, { sandbox: true });
  await s.open('r1');
  let said = '';
  await s.says('r1', async (call) => {
    said = (
      await call('run_command', {
        argv: ['/bin/sh', '-c', `cat a.txt && echo made > made.txt; cat '${s.at('r1')}/a.txt'`],
      })
    ).text;
  });
  assert.match(said, /^Exit code 1\.\none\n.*Operation not permitted/s);
  assert.deepEqual(
    (await s.work('r1')).files.map((entry) => entry.path),
    ['made.txt'],
  );
});

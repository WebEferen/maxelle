import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { socketAddress, subprotocol } from '../cloud-computer/protocol.js';
import { createComputer } from '../cloud-computer/server.js';
import { signToken } from '../cloud-computer/token.js';
import { ApiError } from '../integrations/errors.js';
import {
  opened,
  openLink,
  outline,
  pull,
  push,
  readAgreed,
  type CloudLink,
  type CodeCloud,
} from './cloud.js';
import { createCopy } from './copy.js';
import { folder, repository, write } from './fixtures.js';
import { createCode, type CodeReply } from './service.js';
import type { CodeChat, CodeCloudOutline, CodeState } from './types.js';

const secret = 'k'.repeat(64);
const agentProgram = resolve('packages/cloud-computer/desktop/code-agent.mjs');
const skip = process.platform === 'win32' && 'the agent runs on Linux';

/** The real program and the real agent, run here as one user and without walls. */
async function cloudComputer(t: TestContext) {
  const disk = await folder(t);
  const asked: boolean[] = [];
  const computer = createComputer({
    secret,
    screen: {
      film: () => () => {},
      input: async () => {},
      ask: async () => ({}),
    },
    downloads: '/nowhere',
    browser: async () => 'ws://127.0.0.1:1',
    code: {
      network: true,
      agent(network) {
        asked.push(network);
        return spawn(process.execPath, [agentProgram, disk], { stdio: ['pipe', 'pipe', 'ignore'] });
      },
    },
  });
  computer.server.listen(0, '127.0.0.1');
  await once(computer.server, 'listening');
  t.after(() => computer.close());
  const base = `http://127.0.0.1:${(computer.server.address() as AddressInfo).port}`;
  const sockets: WebSocket[] = [];
  const state = { holds: 0, refuse: '' };
  const cloud: CodeCloud = {
    async socket() {
      if (state.refuse) throw new ApiError(403, state.refuse);
      const token = signToken(secret, 'agent', Date.now() + 60_000);
      const socket = new WebSocket(socketAddress(base, 'code'), [subprotocol, token]);
      sockets.push(socket);
      return socket;
    },
    hold() {
      state.holds++;
      return () => void state.holds--;
    },
    view: () => ({ state: 'on', secondsLeft: 3600 }),
  };
  return { disk, cloud, sockets, asked, state };
}

type Call = (name: string, args?: Record<string, unknown>) => Promise<string>;
function scripted(...script: ((call: Call) => Promise<unknown>)[]) {
  let at = 0;
  const reply: CodeReply = async (_input, tools) => {
    await script[Math.min(at++, script.length - 1)](
      async (name, args = {}) => (await tools.call(name, args)).text,
    );
    return { text: 'Done.' };
  };
  return reply;
}

async function open(t: TestContext, reply: CodeReply, cloud: CodeCloud) {
  const dir = await folder(t);
  const code = createCode({ dir, appData: await folder(t), reply, cloud });
  t.after(() => code.close());
  return { code, dir };
}
type Code = ReturnType<typeof createCode>;
const act = <T>(code: Code, step: string, body: object = {}) =>
  code.act(step, { ...body }) as Promise<T>;

async function settle(code: Code, id: string, asked: string[] = []): Promise<CodeChat> {
  const end = Date.now() + 30_000;
  for (;;) {
    const chat = await act<CodeChat>(code, 'chat', { chat: id });
    if (chat.ask) {
      asked.push(chat.ask.text);
      await act(code, 'answer', { chat: id, ask: chat.ask.id, answer: 'once' }).catch(() => {});
      continue;
    }
    if (!['running', 'waiting'].includes(chat.state)) return chat;
    assert.ok(Date.now() < end, 'The chat did not settle.');
    await new Promise((done) => setTimeout(done, 30));
  }
}

async function copyOf(dir: string, chat: string): Promise<string> {
  const manifest = await readFile(join(dir, 'tasks', chat, 'manifest.json'), 'utf8');
  return (JSON.parse(manifest) as { dir: string }).dir;
}

const model = { provider: 'ollama', model: 'fake', agent: 'niko', agentName: 'Niko' };
const files = {
  '.gitignore': 'private.txt\nout/\n',
  'sum.js': 'export const sum = (a, b) => a - b;\n',
  'old.txt': 'remove me\n',
};
const script = `const fs = require('fs');
fs.writeFileSync('made.txt', fs.readFileSync('sum.js'));
fs.rmSync('old.txt');
fs.mkdirSync('out', { recursive: true });
fs.writeFileSync('out/built.js', 'ignored');
fs.writeFileSync('.env', 'TOKEN=1');
fs.writeFileSync('deploy.pem', 'key');
fs.mkdirSync('node_modules/x', { recursive: true });
fs.writeFileSync('node_modules/x/index.js', '1');
fs.symlinkSync('/etc/hosts', 'hosts.txt');
console.log('ran in', process.cwd().includes('chats'));`;

test('a chat runs its commands in the cloud and brings the changes back', { skip }, async (t) => {
  const root = await repository(t, files);
  await write(root, { '.env': 'SECRET=1\n', 'private.txt': 'mine\n' });
  const computer = await cloudComputer(t);
  const results: string[] = [];
  const reply = scripted(async (call) => {
    await call('replace_in_file', { path: 'sum.js', old: 'a - b', new: 'a + b' });
    results.push(await call('run_command', { argv: ['node', '-e', script] }));
  });
  const { code, dir } = await open(t, reply, computer.cloud);
  const { project } = await act<{ project: string }>(code, 'add', { path: root });
  const send = { project, text: 'Go.', where: 'cloud', ...model };
  await assert.rejects(act(code, 'send', send), /Allow copying/);
  const before = await act<CodeCloudOutline>(code, 'cloud-outline', { project });
  assert.deepEqual([before.files, before.secrets], [3, ['.env']]);
  await act(code, 'allow-cloud', { project });
  const { chat } = await act<{ chat: string }>(code, 'send', send);
  const done = await settle(code, chat);
  assert.equal(done.state, 'review', done.reason);
  assert.equal(done.where, 'cloud');
  assert.match(results[0], /ran in true/);
  assert.match(done.messages.at(-1)!.notes!.join(' '), /Not sent to the cloud computer/);
  assert.deepEqual(done.changes.map((change) => [change.path, change.kind]).sort(), [
    ['made.txt', 'added'],
    ['old.txt', 'deleted'],
    ['sum.js', 'modified'],
  ]);
  const copy = await copyOf(dir, chat);
  for (const path of ['.env', 'deploy.pem', 'hosts.txt', 'out/built.js', 'node_modules/x'])
    assert.ok(!existsSync(join(copy, path)), path);
  assert.equal(
    await readFile(join(copy, 'made.txt'), 'utf8'),
    'export const sum = (a, b) => a + b;\n',
  );
  const there = join(computer.disk, 'chats', chat);
  for (const path of ['private.txt', '.git']) assert.ok(!existsSync(join(there, path)), path);
  assert.equal(await readFile(join(there, '.env'), 'utf8'), 'TOKEN=1');
  assert.equal(computer.state.holds, 0);

  // Nothing reaches the person's files before Accept.
  assert.equal(await readFile(join(root, 'sum.js'), 'utf8'), files['sum.js']);
  await write(root, { 'sum.js': 'changed meanwhile\n' });
  assert.deepEqual(await act(code, 'accept', { chat }), { conflicts: ['sum.js'] });
  assert.equal(
    await readFile(join(root, 'made.txt'), 'utf8'),
    'export const sum = (a, b) => a + b;\n',
  );

  const state = await act<CodeState>(code, 'state');
  assert.equal(state.projects[0].where, 'cloud');
  await act(code, 'remove-chat', { chat });
  for (let tries = 0; tries < 100 && existsSync(there); tries++)
    await new Promise((done) => setTimeout(done, 20));
  assert.ok(!existsSync(there));
});

test('a reset computer gets the copy again, and no hours says so', { skip }, async (t) => {
  const root = await repository(t, files);
  const computer = await cloudComputer(t);
  const results: string[] = [];
  const reply = scripted(async (call) => {
    results.push(await call('run_command', { argv: ['node', '-e', "console.log('ok')"] }));
  });
  const { code } = await open(t, reply, computer.cloud);
  const { project } = await act<{ project: string }>(code, 'add', { path: root });
  await act(code, 'allow-cloud', { project });
  const send = { project, text: 'Go.', where: 'cloud', ...model };
  const { chat } = await act<{ chat: string }>(code, 'send', send);
  await settle(code, chat);
  await rm(join(computer.disk, 'chats'), { recursive: true, maxRetries: 10 });
  computer.sockets[0].close();
  // The place of a chat stays, whatever the next message asks for.
  await act(code, 'send', { ...send, chat, where: 'here' });
  const again = await settle(code, chat);
  assert.equal(again.where, 'cloud');
  assert.match(again.messages.at(-1)!.steps!.join(' '), /was reset/);
  assert.ok(existsSync(join(computer.disk, 'chats', chat, 'sum.js')));

  computer.sockets.at(-1)!.close();
  computer.state.refuse = 'You used all the hours of the cloud computer for this month.';
  await act(code, 'send', { ...send, chat });
  await settle(code, chat);
  assert.match(results.at(-1)!, /used all the hours/);
});

test('a command that needs the network asks first and gets its own agent', { skip }, async (t) => {
  const root = await repository(t, files);
  const computer = await cloudComputer(t);
  const reply = scripted(async (call) => {
    await call('run_command', { argv: ['node', '-e', '1'] });
    await call('run_command', { argv: ['node', '-e', '2'], network: true });
  });
  const { code } = await open(t, reply, computer.cloud);
  const { project } = await act<{ project: string }>(code, 'add', { path: root });
  await act(code, 'allow-cloud', { project });
  const asked: string[] = [];
  const { chat } = await act<{ chat: string }>(code, 'send', {
    project,
    text: 'Go.',
    where: 'cloud',
    ...model,
  });
  await settle(code, chat, asked);
  assert.deepEqual(computer.asked, [false, true]);
  assert.equal(asked.length, 2);
  assert.match(asked[0], /cloud computer and has no network/);
});

test('what the cloud computer names is checked', { skip }, async (t) => {
  const root = await repository(t, { 'a.txt': 'a\n' });
  await write(root, { 'real/b.txt': 'b\n' });
  await symlink('real', join(root, 'inner'));
  const computer = await cloudComputer(t);
  const scratch = await folder(t);
  const about = await outline(root, scratch);
  assert.deepEqual([about.files, about.links], [2, 1]);

  // A computer that lies about its files.
  const lies: CodeCloud = {
    ...computer.cloud,
    async socket() {
      const socket = new EventTarget() as unknown as WebSocket & EventTarget;
      const say = (message: object) =>
        setTimeout(() =>
          socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })),
        );
      let listed = 0;
      let stamp = '';
      Object.assign(socket, {
        close() {},
        send(line: string) {
          const { id, op, ...body } = JSON.parse(line) as {
            id: number;
            op: string;
            stamp: string;
          };
          if (op === 'mark') stamp = body.stamp;
          const named = [
            '../escape.txt',
            '.git/hooks/pre-commit',
            '/etc/x',
            '.env',
            'inner/x',
            'fine',
          ];
          if (op === 'list')
            return say({
              id,
              ok: {
                exists: true,
                stamp,
                folders: [],
                files: listed++ ? named.map((path) => [path, hashOfX, 1, false]) : [],
                links: [],
              },
            });
          if (op === 'get') return say({ id, ok: { data: Buffer.from('x').toString('base64') } });
          return say({ id, ok: { code: 0 } });
        },
      });
      say({ hello: { version: 1, network: false } });
      return socket;
    },
  };
  const reply = scripted(async (call) => {
    await call('run_command', { argv: ['node', '-e', '1'] });
  });
  const { code, dir } = await open(t, reply, lies);
  const { project } = await act<{ project: string }>(code, 'add', { path: root });
  await act(code, 'allow-cloud', { project });
  const { chat } = await act<{ chat: string }>(code, 'send', {
    project,
    text: 'Go.',
    where: 'cloud',
    ...model,
  });
  const done = await settle(code, chat);
  // What it no longer lists is deleted in the copy, for the review to show.
  assert.deepEqual(done.changes.map(({ path, kind }) => `${kind} ${path}`).sort(), [
    'added fine',
    'deleted a.txt',
    'deleted real/b.txt',
  ]);
  const copy = await copyOf(dir, chat);
  for (const path of ['../escape.txt', '.env', 'real/x', '.git/hooks/pre-commit'])
    assert.ok(!existsSync(join(copy, path)), path);
});

const hashOfX = '2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881';

test(
  'a script runs there as a process, and its address is not opened here',
  { skip },
  async (t) => {
    const root = await repository(t, {
      'package.json': '{ "scripts": { "dev": "node serve.js" } }\n',
      'serve.js': "console.log('http://localhost:5173/'); setInterval(() => {}, 1000);\n",
    });
    const computer = await cloudComputer(t);
    const { code } = await open(
      t,
      scripted(async () => {}),
      computer.cloud,
    );
    const { project } = await act<{ project: string }>(code, 'add', { path: root });
    await act(code, 'allow-cloud', { project });
    const { chat } = await act<{ chat: string }>(code, 'send', {
      project,
      text: 'Hello.',
      where: 'cloud',
      ...model,
    });
    await settle(code, chat);
    const ran = await act<{ chat: string }>(code, 'run', { project, script: 'npm run dev' });
    await settle(code, ran.chat);
    const [shown] = (await act<CodeChat>(code, 'chat', { chat: ran.chat })).processes;
    assert.equal((await act<CodeChat>(code, 'chat', { chat: ran.chat })).where, 'cloud');
    assert.deepEqual([shown.state, shown.url], ['running', undefined]);
    for (let tries = 0; tries < 100; tries++) {
      const [now] = (await act<CodeChat>(code, 'chat', { chat: ran.chat })).processes;
      if (now.elsewhere) break;
      await new Promise((done) => setTimeout(done, 30));
    }
    assert.ok((await act<CodeChat>(code, 'chat', { chat: ran.chat })).processes[0].elsewhere);
    await act(code, 'stop-process', { process: shown.id });
    const [after] = (await act<CodeChat>(code, 'chat', { chat: ran.chat })).processes;
    assert.equal(after.state, 'exited');
  },
);

/** A copy and a link to the computer, without the service around them. */
async function linked(t: TestContext, content: Record<string, string>) {
  const root = await repository(t, content);
  const computer = await cloudComputer(t);
  const task = await folder(t);
  const { copy } = await createCopy(root, task, 'copy', false);
  t.after(() => copy.remove().catch(() => {}));
  const link = await openLink(await computer.cloud.socket());
  t.after(() => link.close());
  const chat = 'aaaaaaaa-0000';
  const there = join(computer.disk, 'chats', chat);
  const read = (from: string, path: string) =>
    readFile(join(from, path), 'utf8').catch(() => undefined);
  /** A link on which one path never arrives. */
  const breaking = (path: string): CloudLink => ({
    ...link,
    async put(id, name, data, exec) {
      if (name === path) throw new Error('The line broke.');
      await link.put(id, name, data, exec);
    },
  });
  return {
    copy,
    link,
    there,
    disk: computer.disk,
    chat,
    breaking,
    push: (to = link) => push(to, copy, task, chat),
    list: async () => link.list(chat, opened(copy, await readAgreed(task))),
    pull: () => pull(link, copy, task, chat),
    here: (path: string) => read(copy.dir, path),
    cloud: (path: string) => read(there, path),
  };
}

test('a push that breaks never turns into a change made there', { skip }, async (t) => {
  const at = await linked(t, { 'a.txt': 'a1\n', 'b.txt': 'b1\n', 'c.txt': 'c1\n' });
  await at.push();
  await write(at.copy.dir, { 'a.txt': 'a2\n', 'b.txt': 'b2\n', 'new.txt': 'n2\n' });
  await rm(join(at.copy.dir, 'c.txt'));
  await assert.rejects(at.push(at.breaking('b.txt')), /line broke/);
  assert.equal(await at.cloud('a.txt'), 'a2\n');
  await write(at.copy.dir, { 'a.txt': 'a3\n', 'new.txt': 'n3\n' });
  assert.deepEqual(await at.pull(), { left: [], differ: [], reset: false });
  assert.deepEqual(
    [await at.here('a.txt'), await at.here('b.txt'), await at.here('new.txt')],
    ['a3\n', 'b2\n', 'n3\n'],
  );
  await at.push();
  assert.deepEqual(
    [await at.cloud('a.txt'), await at.cloud('b.txt'), await at.cloud('c.txt')],
    ['a3\n', 'b2\n', undefined],
  );
  // A file that was deleted here and brought back is not deleted again by a broken push.
  await rm(join(at.copy.dir, 'a.txt'));
  await write(at.copy.dir, { 'b.txt': 'b3\n' });
  await assert.rejects(at.push(at.breaking('b.txt')));
  await write(at.copy.dir, { 'a.txt': 'a3\n' });
  await at.pull();
  assert.equal(await at.here('a.txt'), 'a3\n');
});

test('a first push that breaks, also after a reset, deletes nothing here', { skip }, async (t) => {
  const at = await linked(t, { 'a.txt': 'a\n', 'b.txt': 'b\n' });
  await assert.rejects(at.push(at.breaking('b.txt')));
  await at.pull();
  assert.equal(await at.here('b.txt'), 'b\n');
  await at.push();
  await rm(at.there, { recursive: true, maxRetries: 10 });
  await assert.rejects(at.push(at.breaking('b.txt')));
  await at.pull();
  assert.deepEqual([await at.here('a.txt'), await at.here('b.txt')], ['a\n', 'b\n']);
});

test('a file that changed on both sides stays as it is here, and is named', { skip }, async (t) => {
  const at = await linked(t, { 'both.txt': '1\n', 'gone.txt': '1\n', 'kept.txt': '1\n' });
  await at.push();
  await write(at.copy.dir, { 'both.txt': 'here\n', 'gone.txt': 'here\n' });
  await rm(join(at.copy.dir, 'kept.txt'));
  await write(at.there, { 'both.txt': 'there\n', 'kept.txt': 'there\n' });
  await rm(join(at.there, 'gone.txt'));
  const { differ } = await at.pull();
  assert.deepEqual(differ.sort(), ['both.txt', 'gone.txt', 'kept.txt']);
  assert.deepEqual(
    [await at.here('both.txt'), await at.here('gone.txt'), await at.here('kept.txt')],
    ['here\n', 'here\n', undefined],
  );
  await at.push();
  assert.deepEqual(
    [await at.cloud('both.txt'), await at.cloud('gone.txt'), await at.cloud('kept.txt')],
    ['here\n', 'here\n', undefined],
  );
});

test('an ignored folder of 30,000 files is neither listed nor hashed', { skip }, async (t) => {
  const at = await linked(t, {
    '.gitignore': 'target/\n.next/\ndist/*\n!dist/keep.js\n',
    'src/a.ts': 'a\n',
    'dist/keep.js': 'keep\n',
  });
  await at.push();
  const tops = ['target/debug', '.next/cache', 'src/target'];
  // What a build there would leave, without the time a command takes to write it.
  for (const top of tops) await mkdir(join(at.there, top), { recursive: true });
  // In parts, below the number of files a system lets one program hold open.
  for (let done = 0; done < 30_000; done += 200)
    await Promise.all(
      Array.from({ length: 200 }, (_, i) =>
        writeFile(join(at.there, tops[i % 3]!, `${done + i}.o`), 'o'),
      ),
    );
  await write(at.there, { 'made.txt': 'made\n', 'dist/out.js': 'ignored\n' });
  assert.deepEqual(await at.pull(), { left: [], differ: [], reset: false });
  assert.equal(await at.here('made.txt'), 'made\n');
  assert.equal(await at.here('dist/out.js'), undefined);
  await at.push();
  const paths = ['.gitignore', 'dist/keep.js', 'dist/out.js', 'made.txt', 'src/a.ts'];
  await pause(1100);
  assert.deepEqual([...(await at.list()).files.keys()].sort(), paths);
  // Nothing changed, so nothing is read again; a change of the same size is.
  assert.equal((await at.list()).hashed, 0);
  await write(at.there, { 'src/a.ts': 'b\n' });
  const after = await at.list();
  assert.equal(after.hashed, 1);
  await at.pull();
  assert.equal(await at.here('src/a.ts'), 'b\n');
});

/** What a snapshot of the computer holds for this chat. */
async function snapshot(t: TestContext, disk: string) {
  const kept = await folder(t);
  await cp(disk, kept, { recursive: true });
  return async () => {
    await rm(disk, { recursive: true, force: true, maxRetries: 10 });
    await cp(kept, disk, { recursive: true });
  };
}

test('an older snapshot gives nothing back and gets the copy again', { skip }, async (t) => {
  const at = await linked(t, { 'a.txt': 'a1\n', 'b.txt': 'b1\n' });
  await at.push();
  const restore = await snapshot(t, at.disk);
  await write(at.copy.dir, { 'a.txt': 'a2\n', 'new.txt': 'n\n' });
  await at.push();
  await write(at.there, { 'b.txt': 'b2\n' });
  await at.pull();
  await restore();
  // Something the old disk holds that the copy does not.
  await write(at.there, { 'old-build.txt': 'x\n' });
  assert.deepEqual(await at.pull(), { left: [], differ: [], reset: true });
  assert.deepEqual(
    [await at.here('a.txt'), await at.here('b.txt'), await at.here('new.txt')],
    ['a2\n', 'b2\n', 'n\n'],
  );
  assert.equal((await at.push()).reset, true);
  assert.deepEqual(
    [await at.cloud('a.txt'), await at.cloud('b.txt'), await at.cloud('old-build.txt')],
    ['a2\n', 'b2\n', undefined],
  );
  assert.equal((await at.push()).reset, false);
});

test('a missing stamp, or one that something else wrote, is a reset', { skip }, async (t) => {
  const at = await linked(t, { 'a.txt': 'a1\n' });
  const stamp = join(at.disk, 'stamps', at.chat);
  for (const spoil of [() => rm(stamp), () => writeFile(stamp, 'made-up')]) {
    await at.push();
    await write(at.there, { 'a.txt': 'there\n' });
    await spoil();
    assert.equal((await at.pull()).reset, true);
    assert.equal(await at.here('a.txt'), 'a1\n');
    assert.equal((await at.push()).reset, true);
    assert.equal(await at.cloud('a.txt'), 'a1\n');
  }
});

test('an exchange whose stamp did not arrive is not trusted', { skip }, async (t) => {
  const at = await linked(t, { 'a.txt': 'a1\n' });
  await at.push();
  const restore = await snapshot(t, at.disk);
  await write(at.copy.dir, { 'a.txt': 'a2\n' });
  const unmarked: CloudLink = {
    ...at.link,
    mark: async () => {
      throw new Error('The line broke.');
    },
  };
  await assert.rejects(at.push(unmarked), /line broke/);
  assert.equal((await at.pull()).reset, true);
  assert.equal((await at.push()).reset, true);
  // And the snapshot from before it, which holds the stamp of the exchange before.
  await assert.rejects(at.push(unmarked));
  await restore();
  assert.equal((await at.pull()).reset, true);
  assert.equal(await at.here('a.txt'), 'a2\n');
});

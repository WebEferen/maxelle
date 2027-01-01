import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ToolAccess } from '../providers/registry.js';
import {
  createFolders,
  phoneWords,
  type FolderReply,
  type FolderRun,
  type FolderView,
} from './folders.js';
import { folder, repository, write } from './fixtures.js';
import { sandboxed } from './sandbox.js';

type Agent = (call: ToolAccess['call']) => Promise<unknown>;

async function setup(
  t: TestContext,
  { git = true, sandbox = true, unwatched = undefined as number | undefined } = {},
) {
  const files = { 'a.txt': 'one\n', '.env': 'KEY=secret\n', '.gitignore': '.env\n' };
  const project = git ? await repository(t, files) : await folder(t, files);
  const data = await folder(t);
  const inputs: string[] = [];
  let agent: Agent = async () => {};
  const reply: FolderReply = async (input, tools) => {
    inputs.push(JSON.stringify(input));
    await agent(tools!.call);
    return { text: 'Done.' };
  };
  const folders = createFolders({
    dir: join(data, 'folders'),
    appData: data,
    reply,
    sandbox,
    unwatched,
  });
  t.after(() => folders.close());
  const act = <T = FolderView>(step: string, body: Record<string, unknown> = {}) =>
    folders.act(step, { room: 'r1', ...body }) as Promise<T>;
  const on = (step: string, id: string, body: Record<string, unknown> = {}) =>
    folders.act(step, { id, ...body }) as Promise<FolderRun>;
  const ask = async () =>
    (
      await act<{ id: string }>('reply', {
        provider: 'ollama',
        model: 'm',
        messages: [
          { role: 'system', content: 'You are Mira.' },
          { role: 'user', content: 'Change it' },
        ],
      })
    ).id;
  const until = async (id: string, state: string) => {
    for (;;) {
      const run = await on('run', id);
      if (run.state === state) return run;
      assert.ok(['running', 'waiting'].includes(run.state), run.error ?? run.state);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  return {
    project,
    data,
    inputs,
    folders,
    act,
    on,
    ask,
    until,
    plays: (next: Agent) => (agent = next),
    read: (path: string) => readFile(join(project, path), 'utf8'),
  };
}

for (const git of [true, false])
  test(`changes reach the folder only when applied (${git ? 'git' : 'plain'})`, async (t) => {
    const s = await setup(t, { git });
    await s.act('folder', { path: s.project });
    s.plays(async (call) => {
      assert.equal((await call('read_file', { path: '.env' })).failed, true);
      assert.equal((await call('read_file', { path: '../a.txt' })).failed, true);
      await call('replace_in_file', { path: 'a.txt', old: 'one', new: 'two' });
      await call('create_file', { path: 'b.txt', content: 'new\n' });
    });
    const run = await s.until(await s.ask(), 'done');
    assert.equal(run.reply!.steps[0].tool, 'Changed 2 files');
    assert.equal(await s.read('a.txt'), 'one\n');
    const view = await s.act('state');
    assert.deepEqual(
      view.changes.map((c) => [c.path, c.state]),
      [
        ['a.txt', 'pending'],
        ['b.txt', 'pending'],
      ],
    );
    await s.act('accept', { path: 'a.txt' });
    assert.equal(await s.read('a.txt'), 'two\n');
    assert.ok(!existsSync(join(s.project, 'b.txt')));
    await s.act('undo', { path: 'a.txt' });
    assert.equal(await s.read('a.txt'), 'one\n');
    const left = await s.act('discard');
    assert.deepEqual(left.changes, []);
  });

test('a chat can apply by itself, and keeps a file the person changed', async (t) => {
  const s = await setup(t);
  await s.act('folder', { path: s.project });
  await s.act('auto', { on: true });
  s.plays((call) => call('replace_in_file', { path: 'a.txt', old: 'one', new: 'two' }));
  await s.until(await s.ask(), 'done');
  assert.equal(await s.read('a.txt'), 'two\n');
  s.plays(async (call) => {
    await write(s.project, { 'a.txt': 'mine\n' });
    await call('replace_in_file', { path: 'a.txt', old: 'two', new: 'three' });
  });
  await s.until(await s.ask(), 'done');
  assert.equal(await s.read('a.txt'), 'mine\n');
  assert.equal((await s.act('state')).changes[0].state, 'conflict');
});

test('a command waits for a yes, and without a sandbox every time', async (t) => {
  const s = await setup(t, { sandbox: false });
  await s.act('folder', { path: s.project });
  const said: string[] = [];
  s.plays(async (call) => {
    for (let n = 0; n < 2; n++)
      said.push((await call('run_command', { argv: ['node', '-v'] })).text);
  });
  const id = await s.ask();
  const first = (await s.until(id, 'waiting')).ask!;
  assert.match(first.text, /no sandbox/);
  assert.equal(first.remember, undefined);
  await s.on('answer', id, { ask: first.id, answer: 'chat' });
  const second = (await s.until(id, 'waiting')).ask!;
  assert.notEqual(second.id, first.id);
  await s.on('answer', id, { ask: second.id, answer: 'once' });
  await s.until(id, 'done');
  assert.match(said[0], /said no/);
  assert.match(said[1], /Exit code 0/);
});

test('nothing goes to a provider the person did not agree to, and wide folders are refused', async (t) => {
  const s = await setup(t);
  await s.act('folder', { path: s.project });
  const body = { provider: 'openai', model: 'm', messages: [{ role: 'user', content: 'Hi' }] };
  await assert.rejects(s.act('reply', body), /Allow this folder/);
  assert.equal(s.inputs.length, 0);
  await s.act('allow', { provider: 'openai' });
  await s.until((await s.act<{ id: string }>('reply', body)).id, 'done');
  for (const path of ['/', s.data, join(s.data, 'folders'), 'relative'])
    await assert.rejects(s.act('folder', { path }), path);
  await s.act('remove');
  assert.equal((await s.act('state')).folder, undefined);
  assert.equal(await s.read('a.txt'), 'one\n');
});

test('stopping a reply ends it and leaves the folder alone', async (t) => {
  const s = await setup(t);
  await s.act('folder', { path: s.project });
  s.plays(async (call) => {
    await call('create_file', { path: 'b.txt', content: 'x' });
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  const id = await s.ask();
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal((await s.on('stop', id)).state, 'stopped');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.ok(!existsSync(join(s.project, 'b.txt')));
});

test('a damaged state file is moved aside and the runtime still starts', async (t) => {
  const data = await folder(t, {
    'folders/state.json': '{"rooms":{"r1":',
    'other/state.json': '{"rooms":{"r1":{}}}',
  });
  for (const name of ['folders', 'other']) {
    const dir = join(data, name);
    const folders = createFolders({ dir, appData: data, reply: async () => ({ text: '' }) });
    t.after(() => folders.close());
    const view = (await folders.act('state', { room: 'r1' })) as FolderView;
    assert.equal(view.folder, undefined);
    assert.match((await readdir(dir)).join(), /^state\.json\.damaged-\d+$/);
  }
});

test('a waiting question outlasts a window that sleeps, a running reply does not', async (t) => {
  const s = await setup(t, { sandbox: false, unwatched: 100 });
  await s.act('folder', { path: s.project });
  const sleep = () => new Promise((resolve) => setTimeout(resolve, 400));
  s.plays((call) => call('run_command', { argv: ['node', '-v'] }));
  const id = await s.ask();
  await s.until(id, 'waiting');
  await sleep();
  const run = await s.on('run', id);
  assert.equal(run.state, 'waiting');
  assert.match(run.ask!.phone!, /node -v$/);
  s.plays(sleep);
  await s.on('stop', id);
  const next = await s.ask();
  await sleep();
  assert.equal((await s.on('run', next)).state, 'stopped');
});

test('a phone is shown no home path and nothing that looks like a secret', () => {
  const copy = join(homedir(), '.maxelle', 'copy');
  assert.equal(phoneWords('It asks.', `node ${copy}/test.js`, [copy]), 'It asks.\nnode ./test.js');
  for (const command of [
    `cat ${homedir()}/notes.txt`,
    'cat ~/notes.txt',
    'cp a $HOME/b',
    'type C:\\Users\\sam\\notes.txt',
    'curl -H "Authorization: Bearer abc" https://a.test',
    'git clone https://sam:hunter2@a.test/r.git',
    'deploy --key sk-live_1234567890',
    'PGPASSWORD=x psql',
    'run 9f8a7b6c5d4e3f2a1b0c9d8e7f6a5b4c',
    'echo ' + 'x '.repeat(2500),
  ])
    assert.equal(phoneWords('It asks.', command, [copy]), undefined, command);
});

test('the list of the chat goes in with each turn and comes back as it changes', async (t) => {
  const s = await setup(t);
  await s.act('folder', { path: s.project });
  s.plays(async (call) => {
    const said = await call('task_list', { changes: ['done: 1', 'start: 2', 'add: Ship', 7] });
    assert.match(said.text, /2\. \[doing\] "Test"/);
  });
  const { id } = await s.act<{ id: string }>('reply', {
    provider: 'ollama',
    model: 'm',
    messages: [{ role: 'user', content: 'Go on' }],
    list: [
      { id: 1, text: 'Read', state: 'doing' },
      { id: 2, text: 'Test', state: 'todo' },
    ],
  });
  const run = await s.until(id, 'done');
  assert.deepEqual(
    run.list!.map((item) => item.state),
    ['done', 'doing', 'todo'],
  );
  assert.match(s.inputs[0], /2\. \[todo\]/);
  assert.doesNotMatch(s.inputs[0], /"list":/);
});

test('a program left running is listed, stopped on request and ended with the folder', async (t) => {
  const s = await setup(t, { sandbox: false });
  await s.act('folder', { path: s.project });
  const serve = [
    'node',
    '-e',
    'console.log("http://localhost:4321/"); setInterval(() => {}, 1000)',
  ];
  s.plays(async (call) => {
    assert.match((await call('start_process', { name: 'Server', argv: serve })).text, /Running/);
  });
  const run = async () => {
    const id = await s.ask();
    const { ask } = await s.until(id, 'waiting');
    await s.on('answer', id, { ask: ask!.id, answer: 'once' });
    await s.until(id, 'done');
  };
  const listed = async () =>
    (await s.act<{ processes: { id: string; room: string; url?: string }[] }>('processes'))
      .processes;
  await run();
  const [one] = await listed();
  assert.equal(one.room, 'r1');
  assert.equal(one.url, 'http://localhost:4321/');
  await s.act('kill', { process: one.id });
  assert.deepEqual(await listed(), []);
  await run();
  assert.equal((await listed()).length, 1);
  await s.act('remove');
  assert.deepEqual(await listed(), []);
});

test(
  'asked to work until a check passes, the app runs it itself round after round',
  { skip: !sandboxed() && 'macOS only' },
  async (t) => {
    const s = await setup(t, { sandbox: true });
    await s.act('folder', { path: s.project });
    const check = ['node', '-e', "process.exit(require('fs').existsSync('done.txt') ? 0 : 1)"];
    let round = 0;
    s.plays(async (call) => {
      if (++round === 1) {
        await call('work_until_passes', { argv: check });
        assert.equal((await call('work_until_passes', { argv: ['true'] })).failed, true);
      } else await call('create_file', { path: 'done.txt', content: 'x' });
    });
    const id = await s.ask();
    const { ask } = await s.until(id, 'waiting');
    await s.on('answer', id, { ask: ask!.id, answer: 'once' });
    const run = await s.until(id, 'done');
    assert.match(run.reply!.text, /The check passed after 2 rounds\.$/);
    assert.match(s.inputs[1], /The check failed with exit code 1/);
  },
);

test('rounds that get nowhere stop and ask', { skip: !sandboxed() && 'macOS only' }, async (t) => {
  const s = await setup(t, { sandbox: true });
  await s.act('folder', { path: s.project });
  s.plays((call) => call('work_until_passes', { argv: ['node', '-e', 'process.exit(1)'] }));
  const id = await s.ask();
  const first = await s.until(id, 'waiting');
  await s.on('answer', id, { ask: first.ask!.id, answer: 'once' });
  const stalled = await s.until(id, 'waiting');
  assert.equal(stalled.ask!.command, '');
  await s.on('answer', id, { ask: stalled.ask!.id, answer: 'no' });
  assert.match((await s.until(id, 'done')).reply!.text, /after 4 rounds, with no progress/);
});

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { createCode, failures, type CodeReply } from './service.js';
import { sandboxed } from './sandbox.js';
import { folder, git, repository, write } from './fixtures.js';
import type { CodeChat, CodeDiff, CodeState } from './types.js';

type Code = ReturnType<typeof createCode>;
type Call = (name: string, args?: Record<string, unknown>) => Promise<string>;
type Message = { role: string; content: string; files?: { name: string }[] };
/** A model that does what the script says, one entry for each run. The last one repeats. */
function scripted(...script: ((call: Call, prompt: string) => Promise<unknown>)[]) {
  const prompts: string[] = [];
  const sent: Message[][] = [];
  const reply: CodeReply = async (input, tools) => {
    const messages = input.messages as Message[];
    sent.push(messages);
    prompts.push(messages.at(-1)!.content);
    const round = script[Math.min(prompts.length, script.length) - 1];
    await round(
      async (name, args = {}) => (await tools.call(name, args)).text,
      messages.at(-1)!.content,
    );
    return { text: 'I changed it.' };
  };
  return { reply, prompts, sent };
}

async function open(t: TestContext, reply: CodeReply, dir?: string, minute?: number) {
  const opened: { code?: Code } = {};
  // Before the folders go: Windows keeps the folder of a running program.
  t.after(() => opened.code?.close());
  dir ??= await folder(t);
  const code = createCode({ dir, appData: await folder(t), reply, ...(minute ? { minute } : {}) });
  opened.code = code;
  return { code, dir };
}

const act = <T>(code: Code, step: string, body: object = {}) =>
  code.act(step, { ...body }) as Promise<T>;
const view = (code: Code, chat: string) => act<CodeChat>(code, 'chat', { chat });
const last = (chat: CodeChat) => chat.messages.at(-1)!;

async function settle(code: Code, id: string, answer = 'once'): Promise<CodeChat> {
  const end = Date.now() + 30_000;
  for (;;) {
    const chat = await view(code, id);
    if (chat.ask) {
      await act(code, 'answer', { chat: id, ask: chat.ask.id, answer }).catch(() => {});
      continue;
    }
    if (!['running', 'waiting'].includes(chat.state)) return chat;
    assert.ok(Date.now() < end, 'The chat did not settle.');
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}

const PRINT =
  "process.stdout.write(require('fs').readFileSync('node_modules/left/index.js','utf8'))";
const model = { provider: 'ollama', model: 'fake', agent: 'niko', agentName: 'Niko' };
const project = {
  'package.json': '{ "name": "sum", "type": "module", "scripts": { "test": "node --test" } }\n',
  'sum.js': 'export const sum = (a, b) => a - b;\n',
  'sum.test.js': `import assert from 'node:assert/strict';
import test from 'node:test';
import { sum } from './sum.js';
test('adds', () => assert.equal(sum(2, 3), 5));
`,
};

async function start(code: Code, root: string, more: object = {}) {
  const { project: id } = await act<{ project: string }>(code, 'add', { path: root });
  const { chat } = await act<{ chat: string }>(code, 'send', {
    project: id,
    text: 'Make the test pass.',
    ...model,
    ...more,
  });
  return { id, chat };
}

test('a failing test is fixed, checked and accepted', async (t) => {
  const root = await repository(t, project);
  await write(root, { 'notes.txt': 'uncommitted\n' });
  const head = git(root, 'rev-parse', 'HEAD');
  const results: string[] = [];
  const fake = scripted(
    async (call) => {
      await call('set_plan', { steps: ['Look', 'Fix'] });
      results.push(await call('list_files'));
      results.push(await call('run_command', { argv: ['node', '--test'] }));
    },
    async (call, prompt) => {
      assert.match(prompt, /failed with exit code 1/);
      results.push(await call('search_text', { text: 'a - b' }));
      results.push(await call('replace_in_file', { path: 'sum.js', old: 'a - b', new: 'a + b' }));
      await call('goal_reached', { summary: 'Sum adds now.' });
    },
  );
  const { code } = await open(t, fake.reply);
  const { chat } = await start(code, root, { check: 'node --test' });
  const done = await settle(code, chat);
  assert.equal(done.state, 'review', done.reason);
  assert.equal(done.goal?.round, 2);
  assert.ok(last(done).check?.ok);
  assert.equal(last(done).text, 'Sum adds now.');
  assert.deepEqual(done.messages[1].plan, ['Look', 'Fix']);
  assert.ok(last(done).steps?.includes('Changed sum.js'));
  assert.match(results[0], /sum\.js/);
  assert.match(results[1], /Exit code 1/);
  assert.match(results[2], /sum\.js:1/);
  assert.deepEqual(
    done.changes.map(({ path, kind }) => [path, kind]),
    [['sum.js', 'modified']],
  );
  assert.equal(await readFile(join(root, 'sum.js'), 'utf8'), project['sum.js']);
  const diff = await act<CodeDiff>(code, 'diff', { chat, path: 'sum.js' });
  assert.deepEqual(
    diff.lines.map(({ kind }) => kind),
    ['removed', 'added'],
  );
  assert.deepEqual(await act(code, 'accept', { chat }), { conflicts: [] });
  assert.equal((await view(code, chat)).state, 'idle');
  assert.match(await readFile(join(root, 'sum.js'), 'utf8'), /a \+ b/);
  assert.equal(await readFile(join(root, 'notes.txt'), 'utf8'), 'uncommitted\n');
  assert.equal(git(root, 'rev-parse', 'HEAD'), head);
  await act(code, 'undo', { chat, path: 'sum.js' });
  assert.equal(await readFile(join(root, 'sum.js'), 'utf8'), project['sum.js']);
});

test('the check decides, and without progress the person is asked', async (t) => {
  const root = await repository(t, project);
  const fake = scripted(async (call) => {
    await call('goal_reached', { summary: 'All done, trust me.' });
  });
  const { code } = await open(t, fake.reply);
  const { chat } = await start(code, root, { check: 'node --test' });
  let asked = 0;
  for (;;) {
    const now = await view(code, chat);
    if (now.ask?.kind === 'command') {
      await act(code, 'answer', { chat, ask: now.ask.id, answer: 'once' });
    } else if (now.ask) {
      assert.equal(now.ask.kind, 'stall');
      assert.equal(now.goal?.round, 4);
      asked++;
      await act(code, 'answer', { chat, ask: now.ask.id, answer: 'no' });
    }
    if (now.state === 'stopped') break;
    assert.notEqual(now.state, 'review');
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  assert.equal(asked, 1);
});

test('rounds and time are limited, and stopping works at once', async (t) => {
  const root = await repository(t, project);
  const fake = scripted(async (call) => {
    await call('list_files');
  });
  const { code } = await open(t, fake.reply);
  const { chat } = await start(code, root, { check: 'node --test', rounds: 2 });
  const after = await settle(code, chat);
  assert.equal(after.state, 'paused');
  assert.match(after.reason, /2 rounds/);
  await act(code, 'continue', { chat, ...model });
  assert.equal((await settle(code, chat)).goal?.round, 4);
  assert.match(fake.prompts[2], /failed with exit code 1/);

  const hang: CodeReply = (_input, _tools, signal) =>
    new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(new Error('aborted'))),
    );
  const slow = await open(t, hang, undefined, 200);
  const late = await start(slow.code, await repository(t, project), {
    check: 'node --test',
    minutes: 1,
  });
  const timed = await settle(slow.code, late.chat);
  assert.equal(timed.state, 'paused');
  assert.match(timed.reason, /time limit/);

  const other = await open(t, hang);
  const held = await start(other.code, await repository(t, project));
  await assert.rejects(
    act(other.code, 'send', { project: held.id, chat: held.chat, text: 'x', ...model }),
    /working/,
  );
  await act(other.code, 'stop', { chat: held.chat });
  assert.equal((await settle(other.code, held.chat)).state, 'stopped');
});

test('a chat answers in turns and remembers, within bounds', async (t) => {
  const root = await repository(t, project);
  const fake = scripted(async () => {});
  const { code } = await open(t, fake.reply);
  const { id, chat } = await start(code, root, { text: 'What is here?' });
  const first = await settle(code, chat);
  assert.equal(first.state, 'idle');
  assert.equal(first.title, 'What is here?');
  assert.equal(first.where, 'here');
  assert.deepEqual(first.changes, []);
  await act(code, 'project-settings', { project: id, instructions: 'Use tabs.', agent: 'niko' });
  for (let i = 0; i < 14; i++) {
    await act(code, 'send', { project: id, chat, text: `Question ${i}`, ...model });
    await settle(code, chat);
  }
  const sent = fake.sent.at(-1)!;
  assert.match(sent[0].content, /Use tabs\./);
  assert.equal(sent[1].role, 'user');
  assert.equal(sent.length, 1 + 24 + 1);
  assert.equal(sent.at(-1)!.content, 'Question 13');
  assert.equal(sent.at(-2)!.content, 'I changed it.');
  assert.equal((await view(code, chat)).messages.length, 30);
});

test('files go with their message and leave with the chat', async (t) => {
  const root = await repository(t, project);
  const fake = scripted(async () => {});
  const dir = await folder(t);
  const code = createCode({
    dir,
    appData: await folder(t),
    reply: fake.reply,
    attach: async (input) => ({
      ...input,
      messages: (input.messages as Message[]).map(({ files, ...message }) => ({
        ...message,
        content: [message.content, ...(files ?? []).map((file) => `<${file.name}>`)].join(' '),
      })),
    }),
  });
  t.after(() => code.close());
  const file = { id: 'f1', name: 'notes.txt', size: 3 };
  const { id, chat } = await start(code, root, { text: '', files: [file] });
  await settle(code, chat);
  assert.equal(fake.prompts[0], 'Look at the attached files. <notes.txt>');
  assert.equal((await view(code, chat)).title, 'notes.txt');
  assert.deepEqual(await act(code, 'remove-chat', { chat }), { files: [file] });
  const [only] = (await act<CodeState>(code, 'state')).projects;
  assert.deepEqual([only.id, only.chats.length], [id, 0]);
  assert.equal(git(root, 'worktree', 'list').trim().split('\n').length, 1);
});

test('the copy follows the files of the person while nothing waits', async (t) => {
  const root = await repository(t, project);
  const seen: string[] = [];
  const fake = scripted(
    async (call) => {
      seen.push(await call('read_file', { path: 'sum.js' }));
    },
    async (call) => {
      seen.push(await call('read_file', { path: 'sum.js' }));
      seen.push(await call('list_files'));
      await call('create_file', { path: 'mine.txt', content: 'agent\n' });
    },
    async (call) => {
      seen.push(await call('read_file', { path: 'sum.js' }));
    },
  );
  const { code } = await open(t, fake.reply);
  const { id, chat } = await start(code, root);
  await settle(code, chat);
  await write(root, { 'sum.js': 'export const sum = () => 1;\n', 'new.txt': 'new\n' });
  await rm(join(root, 'sum.test.js'));
  const again = async () => {
    await act(code, 'send', { project: id, chat, text: 'And now?', ...model });
    return settle(code, chat);
  };
  const second = await again();
  assert.match(seen[1], /=> 1/);
  assert.match(seen[2], /new\.txt/);
  assert.doesNotMatch(seen[2], /sum\.test/);
  assert.ok(last(second).steps?.some((step) => /up to date/.test(step)));
  assert.deepEqual(
    second.changes.map(({ path }) => path),
    ['mine.txt'],
  );
  // Something waits now, so the copy stays as it is.
  await write(root, { 'sum.js': 'export const sum = () => 2;\n' });
  await again();
  assert.match(seen[3], /=> 1/);
});

test('a task of a project is worked on in a chat', async (t) => {
  const root = await repository(t, project);
  const { code } = await open(t, scripted(async () => {}).reply);
  const { project: id } = await act<{ project: string }>(code, 'add', { path: root });
  const added = await act<CodeState>(code, 'task-add', { project: id, title: 'Tidy up' });
  const [todo] = added.projects[0].tasks;
  assert.equal(todo.state, 'todo');
  const { chat } = await act<{ chat: string }>(code, 'send', {
    project: id,
    task: todo.id,
    text: 'Tidy up',
    ...model,
  });
  await settle(code, chat);
  const task = async () => (await act<CodeState>(code, 'state')).projects[0].tasks[0];
  assert.deepEqual([(await task()).chat, (await task()).state], [chat, 'waiting']);
  await act(code, 'task-edit', { task: todo.id, done: true });
  assert.equal((await task()).state, 'done');
  await act(code, 'remove-chat', { chat });
  assert.equal((await task()).chat, undefined);
  await act(code, 'task-remove', { task: todo.id });
  assert.equal(await task(), undefined);
});

test('stored tasks of before become chats and nothing is lost', async (t) => {
  const root = await repository(t, project);
  const dir = await folder(t);
  const stored = JSON.stringify({
    projects: [{ id: 'p1', name: 'sum', path: root, providers: ['openai'], rules: [] }],
    tasks: [
      {
        id: 't1',
        project: 'p1',
        title: 'Make the test pass.',
        goal: 'Make the test pass.',
        done: 'All green.',
        check: 'node --test',
        agent: 'Niko',
        instructions: 'Be careful.',
        state: 'review',
        round: 2,
        maxRounds: 12,
        rounds: 12,
        minutes: 60,
        plan: ['Look', 'Fix'],
        steps: ['Round 1', 'Changed sum.js'],
        reason: 'The check passed. Look at the changes.',
        text: 'Sum adds now.',
        lastCheck: { round: 2, ok: true, code: 0, output: 'ok' },
        notes: ['Not in the copy: .env.'],
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-01T11:00:00.000Z',
      },
      {
        id: 't2',
        project: 'p1',
        title: 'Second',
        goal: 'Second',
        done: '',
        check: '',
        agent: 'Ada',
        instructions: '',
        state: 'running',
        round: 1,
        maxRounds: 12,
        rounds: 12,
        minutes: 60,
        plan: [],
        steps: [],
        reason: '',
        text: '',
        notes: [],
        createdAt: '2026-12-02T10:00:00.000Z',
        updatedAt: '2026-12-02T11:00:00.000Z',
      },
    ],
  });
  await write(dir, { 'state.json': stored });
  const fake = scripted(async () => {});
  const first = await open(t, fake.reply, dir);
  const [only] = (await act<CodeState>(first.code, 'state')).projects;
  assert.deepEqual(
    only.chats.map(({ id, title, state }) => [id, title, state]),
    [
      ['t2', 'Second', 'interrupted'],
      ['t1', 'Make the test pass.', 'review'],
    ],
  );
  assert.deepEqual(only.providers, ['openai']);
  const chat = await view(first.code, 't1');
  assert.equal(chat.messages[0].text, 'Make the test pass.\n\nIt is done when:\nAll green.');
  assert.equal(chat.messages[1].text, 'Sum adds now.');
  assert.deepEqual(chat.messages[1].notes, ['Not in the copy: .env.']);
  assert.deepEqual(chat.messages[1].steps, ['Round 1', 'Changed sum.js']);
  assert.deepEqual(chat.messages[1].plan, ['Look', 'Fix']);
  assert.ok(chat.messages[1].check?.ok);
  assert.equal(chat.goal?.check, 'node --test');
  assert.equal(chat.goal?.round, 2);
  assert.equal(await readFile(join(dir, 'state.v1.json'), 'utf8'), stored);
  await first.code.close();
  const second = await open(t, fake.reply, dir);
  assert.equal((await view(second.code, 't1')).messages.length, 2);
});

test('a chat stops even when its state cannot be saved', async (t) => {
  const root = await repository(t, project);
  let stopped = false;
  let asked!: () => void;
  const working = new Promise<void>((resolve) => (asked = resolve));
  const hang: CodeReply = (_input, _tools, signal) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        stopped = true;
        reject(new Error('aborted'));
      });
      asked();
    });
  const { code, dir } = await open(t, hang);
  await start(code, root);
  await working;
  await rm(dir, { recursive: true, force: true, maxRetries: 10 });
  await code.close();
  assert.ok(stopped);
});

test('a stop while the copy is being made is not lost', async (t) => {
  const root = await repository(t, project);
  const fake = scripted(async () => {});
  const { code } = await open(t, fake.reply);
  const { chat } = await start(code, root);
  await act(code, 'stop', { chat });
  assert.equal((await settle(code, chat)).state, 'stopped');
  await act(code, 'remove-chat', { chat });
  assert.equal(fake.prompts.length, 0);
  assert.equal(git(root, 'worktree', 'list').trim().split('\n').length, 1);
});

test('a chat goes on after the app was closed', async (t) => {
  const root = await repository(t, project);
  let written!: () => void;
  const wrote = new Promise<void>((resolve) => (written = resolve));
  const first: CodeReply = async (_input, tools, signal, onText) => {
    await tools.call('create_file', { path: 'half.txt', content: 'half\n' });
    onText?.('Half way');
    written();
    return new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(new Error('aborted'))),
    );
  };
  const before = await open(t, first);
  const { chat } = await start(before.code, root);
  await wrote;
  assert.deepEqual(await act(before.code, 'draft', { chat }), { text: 'Half way', thought: '' });
  await assert.rejects(act(before.code, 'accept', { chat }), /Stop the chat first/);
  await before.code.close();
  const fake = scripted(async (call) => {
    assert.match(await call('read_file', { path: 'half.txt' }), /half/);
  });
  const after = await open(t, fake.reply, before.dir);
  const shown = await view(after.code, chat);
  assert.equal(shown.state, 'interrupted');
  assert.equal(last(shown).text, 'Half way');
  assert.deepEqual(
    shown.changes.map(({ path }) => path),
    ['half.txt'],
  );
  await act(after.code, 'continue', { chat, ...model });
  assert.equal((await settle(after.code, chat)).state, 'review');
  assert.equal(fake.prompts[0], 'Go on where you stopped.');
});

test('commands ask, a yes for the project is remembered, and a no holds', async (t) => {
  const root = await repository(t, { ...project, 'ok.js': 'console.log("fine")\n' });
  const said: string[] = [];
  const fake = scripted(async (call) => {
    for (let i = 0; i < 2; i++) said.push(await call('run_command', { argv: ['node', 'ok.js'] }));
    said.push(await call('run_command', { argv: ['npm', 'install'] }));
    said.push(await call('run_command', { argv: ['git', 'push'] }));
    said.push(await call('run_command', { argv: ['rm', '-rf', root] }));
    said.push(await call('read_file', { path: '../x' }));
    said.push(await call('delete_file', { path: '.git' }));
  });
  const { code } = await open(t, fake.reply);
  const { id, chat } = await start(code, root);
  const asked: string[] = [];
  for (;;) {
    const now = await view(code, chat);
    if (now.ask) {
      asked.push(now.ask.command!);
      const answer =
        now.ask.command === 'node ok.js' ? (now.ask.remember ? 'project' : 'once') : 'no';
      await act(code, 'answer', { chat, ask: now.ask.id, answer });
    } else if (now.state === 'idle') break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (sandboxed()) assert.deepEqual(asked, ['node ok.js', 'npm install']);
  assert.match(said[0], /fine/);
  assert.match(said[2], /said no/);
  assert.match(said[3], /git commands/);
  assert.ok(existsSync(join(root, 'sum.js')));
  assert.match(said[5], /cannot leave/);
  const state = await act<CodeState>(code, 'state');
  if (sandboxed())
    assert.deepEqual(state.projects.find((entry) => entry.id === id)!.rules, ['node ok.js …']);
});

test('processes are shown, restarted and ended with their project', async (t) => {
  const root = await repository(t, {
    'serve.js':
      'require("http").createServer((q, r) => r.end("hi")).listen(0, "127.0.0.1", function () { console.log("\\x1b[32mhttp://localhost:" + this.address().port + "\\x1b[0m", process.pid) })\n',
  });
  let answer = '';
  const fake = scripted(async (call) => {
    answer = await call('start_process', { name: 'Server', argv: ['node', 'serve.js'] });
  });
  const { code } = await open(t, fake.reply);
  const { id, chat } = await start(code, root);
  const done = await settle(code, chat);
  const [server] = done.processes;
  assert.equal(server.state, 'running', answer);
  assert.match(server.url!, /^http:\/\/localhost:\d+$/);
  assert.doesNotMatch(server.output, /\x1b/);
  assert.equal(await (await fetch(server.url!)).text(), 'hi');
  await act(code, 'stop-process', { process: server.id });
  await assert.rejects(fetch(server.url!));
  await act(code, 'restart-process', { process: server.id });
  let again: CodeChat;
  do {
    await new Promise((resolve) => setTimeout(resolve, 50));
    again = await view(code, chat);
  } while (!again.processes[0].url);
  const url = again.processes[0].url!;
  await act(code, 'remove', { project: id });
  await assert.rejects(fetch(url));
});

test('a cloud model needs a yes, and odd folders and assistants are refused', async (t) => {
  const root = await repository(t, project);
  const { code, dir } = await open(t, scripted(async () => {}).reply);
  const { project: id } = await act<{ project: string }>(code, 'add', { path: root });
  const body = { project: id, text: 'x', model: 'm', agent: 'niko', agentName: 'Niko' };
  await assert.rejects(act(code, 'send', { ...body, provider: 'openai' }), /Allow sending/);
  await assert.rejects(act(code, 'send', { ...body, provider: 'hermes' }), /cannot use/);
  await assert.rejects(act(code, 'add', { path: '/' }), /one project/);
  await assert.rejects(act(code, 'add', { path: process.env.HOME! }), /one project/);
  await assert.rejects(act(code, 'constructor'), /Unknown step/);
  await act(code, 'allow-provider', { project: id, provider: 'openai' });
  const { chat } = await act<{ chat: string }>(code, 'send', {
    ...body,
    provider: 'openai',
    apiKey: 'sk-test-not-real',
  });
  await settle(code, chat);
  assert.doesNotMatch(await readFile(join(dir, 'state.json'), 'utf8'), /sk-test/);
});

test('rounds are compared by how much still fails', () => {
  assert.equal(failures('ℹ pass 1\nℹ fail 3', 1), 3);
  assert.equal(failures('2 failed, 5 passed', 1), 2);
  assert.equal(failures('boom', 1), 1);
  assert.equal(failures('', 0), 0);
});

test('three chats work at once and a fourth waits its turn', async (t) => {
  const root = await repository(t, project);
  const waiting: (() => void)[] = [];
  const fake = scripted(() => new Promise<void>((done) => waiting.push(done)));
  const { code } = await open(t, fake.reply);
  const { id, chat } = await start(code, root);
  const more = async (text: string) =>
    (await act<{ chat: string }>(code, 'send', { project: id, text, ...model })).chat;
  const chats = [chat, await more('Two'), await more('Three'), await more('Four')];
  const fifth = await more('Five');
  const stateOf = async (chat: string) => (await view(code, chat)).state;
  const reach = async (count: number) => {
    const end = Date.now() + 20_000;
    while (waiting.length < count) {
      assert.ok(Date.now() < end, 'No model was asked.');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  await reach(3);
  assert.equal(await stateOf(chats[3]), 'queued');
  assert.match((await view(code, chats[3])).reason, /3 chats are working/);
  await assert.rejects(
    act(code, 'send', { project: id, chat: chats[3], text: 'Again', ...model }),
    /still working/,
  );
  // One that waits can be stopped, and it never starts.
  await act(code, 'stop', { chat: fifth });
  assert.equal(await stateOf(fifth), 'stopped');
  waiting[0]();
  await reach(4);
  assert.equal(await stateOf(chats[3]), 'running');
  for (const done of waiting.slice(1)) done();
  for (const chat of chats) assert.equal((await settle(code, chat)).state, 'idle');
  assert.equal(fake.prompts.length, 4);
});

test('a script of the project runs in a copy, once asked for, and only what it declares', async (t) => {
  const root = await repository(t, {
    ...project,
    'package.json':
      '{ "name": "sum", "type": "module", "scripts": { "start": "node serve.js" } }\n',
    'serve.js': "console.log('http://localhost:4321/');\nsetInterval(() => {}, 1000);\n",
  });
  const fake = scripted(async () => assert.fail('No model runs a script.'));
  const { code } = await open(t, fake.reply);
  const { project: id } = await act<{ project: string }>(code, 'add', { path: root });
  const folderOf = await act<{ scripts: string[]; commit?: { subject: string } }>(code, 'project', {
    project: id,
  });
  assert.deepEqual(folderOf.scripts, ['npm start']);
  assert.equal(folderOf.commit?.subject, 'start');
  await assert.rejects(act(code, 'run', { project: id, script: 'rm -rf /' }), /no such script/);
  const { chat } = await act<{ chat: string }>(code, 'run', { project: id, script: 'npm start' });
  const ran = await settle(code, chat);
  assert.equal(ran.script, 'npm start');
  assert.match(last(ran).text, /It runs|It ended/);
  assert.equal(ran.processes.length, 1);
  assert.deepEqual(fake.prompts, []);
  const tree = await act<{ files: string[] }>(code, 'tree', { chat });
  assert.ok(tree.files.includes('serve.js'));
  // Again in the same chat, with one process.
  const again = await act<{ chat: string }>(code, 'run', { project: id, script: 'npm start' });
  assert.equal(again.chat, chat);
  const second = await settle(code, chat);
  assert.equal(second.processes.filter(({ state }) => state === 'running').length <= 1, true);
});

test('installed packages follow the lock file while nothing waits', async (t) => {
  const root = await repository(t, {
    ...project,
    '.gitignore': 'node_modules\n',
    'package-lock.json': '{ "v": 1 }\n',
  });
  await write(root, { 'node_modules/left/index.js': 'one\n' });
  const seen: string[] = [];
  const fake = scripted(async (call) => {
    seen.push(await call('run_command', { argv: ['node', '-e', PRINT] }));
  });
  const { code } = await open(t, fake.reply);
  const { id, chat } = await start(code, root);
  await settle(code, chat);
  await write(root, {
    'package-lock.json': '{ "v": 2 }\n',
    'node_modules/left/index.js': 'two\n',
  });
  await act(code, 'send', { project: id, chat, text: 'Again', ...model });
  const after = await settle(code, chat);
  assert.match(seen[0], /one/);
  assert.match(seen[1], /two/);
  assert.ok(last(after).steps?.includes('Refreshed the installed packages'));
});

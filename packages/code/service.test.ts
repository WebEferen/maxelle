import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { createCode, failures, type CodeReply } from './service.js';
import { sandboxed } from './sandbox.js';
import { folder, git, repository, write } from './fixtures.js';
import type { CodeDiff, CodeState, CodeTask } from './types.js';

type Code = ReturnType<typeof createCode>;
type Call = (name: string, args?: Record<string, unknown>) => Promise<string>;
/** A model that does what the script says, one entry for each round. The last one repeats. */
function scripted(...script: ((call: Call, prompt: string) => Promise<unknown>)[]) {
  const prompts: string[] = [];
  const reply: CodeReply = async (input, tools) => {
    const messages = input.messages as { content: string }[];
    prompts.push(messages[1].content);
    const round = script[Math.min(prompts.length, script.length) - 1];
    await round(
      async (name, args = {}) => (await tools.call(name, args)).text,
      messages[1].content,
    );
    return { text: 'I changed it.' };
  };
  return { reply, prompts };
}

async function open(t: TestContext, reply: CodeReply, dir?: string, minute?: number) {
  dir ??= await folder(t);
  const code = createCode({ dir, appData: await folder(t), reply, ...(minute ? { minute } : {}) });
  t.after(() => code.close());
  return { code, dir };
}

const act = <T>(code: Code, step: string, body: object = {}) =>
  code.act(step, { ...body }) as Promise<T>;
const view = (code: Code, task: string) => act<CodeTask>(code, 'task', { task });

async function settle(code: Code, id: string, answer = 'once'): Promise<CodeTask> {
  const end = Date.now() + 30_000;
  for (;;) {
    const task = await view(code, id);
    if (task.ask) {
      await act(code, 'answer', { task: id, ask: task.ask.id, answer }).catch(() => {});
      continue;
    }
    if (!['running', 'waiting'].includes(task.state)) return task;
    assert.ok(Date.now() < end, 'The task did not settle.');
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
}

const model = { provider: 'ollama', model: 'fake', agent: 'Niko' };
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
  const { task } = await act<{ task: string }>(code, 'start', {
    project: id,
    goal: 'Make the test pass.',
    ...model,
    ...more,
  });
  return { id, task };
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
  const { task } = await start(code, root, { check: 'node --test' });
  const done = await settle(code, task);
  assert.equal(done.state, 'review', done.reason);
  assert.equal(done.round, 2);
  assert.ok(done.lastCheck?.ok);
  assert.equal(done.text, 'Sum adds now.');
  assert.deepEqual(done.plan, ['Look', 'Fix']);
  assert.match(results[0], /sum\.js/);
  assert.match(results[1], /Exit code 1/);
  assert.match(results[2], /sum\.js:1/);
  assert.deepEqual(
    done.changes.map(({ path, kind }) => [path, kind]),
    [['sum.js', 'modified']],
  );
  assert.equal(await readFile(join(root, 'sum.js'), 'utf8'), project['sum.js']);
  const diff = await act<CodeDiff>(code, 'diff', { task, path: 'sum.js' });
  assert.deepEqual(
    diff.lines.map(({ kind }) => kind),
    ['removed', 'added'],
  );
  assert.deepEqual(await act(code, 'accept', { task }), { conflicts: [] });
  assert.match(await readFile(join(root, 'sum.js'), 'utf8'), /a \+ b/);
  assert.equal(await readFile(join(root, 'notes.txt'), 'utf8'), 'uncommitted\n');
  assert.equal(git(root, 'rev-parse', 'HEAD'), head);
  await act(code, 'undo', { task, path: 'sum.js' });
  assert.equal(await readFile(join(root, 'sum.js'), 'utf8'), project['sum.js']);
});

test('the check decides, and without progress the person is asked', async (t) => {
  const root = await repository(t, project);
  const fake = scripted(async (call) => {
    await call('goal_reached', { summary: 'All done, trust me.' });
  });
  const { code } = await open(t, fake.reply);
  const { task } = await start(code, root, { check: 'node --test' });
  let asked = 0;
  for (;;) {
    const now = await view(code, task);
    if (now.ask?.kind === 'command') {
      await act(code, 'answer', { task, ask: now.ask.id, answer: 'once' });
    } else if (now.ask) {
      assert.equal(now.ask.kind, 'stall');
      assert.equal(now.round, 4);
      asked++;
      await act(code, 'answer', { task, ask: now.ask.id, answer: 'no' });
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
  const { task } = await start(code, root, { check: 'node --test', rounds: 2 });
  const after = await settle(code, task);
  assert.equal(after.state, 'paused');
  assert.match(after.reason, /2 rounds/);
  await act(code, 'continue', { task, note: 'Try again', ...model });
  assert.equal((await settle(code, task)).round, 4);
  assert.match(fake.prompts[2], /Try again/);

  const hang: CodeReply = (_input, _tools, signal) =>
    new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(new Error('aborted'))),
    );
  const slow = await open(t, hang, undefined, 200);
  const late = await start(slow.code, await repository(t, project), { minutes: 1 });
  const timed = await settle(slow.code, late.task);
  assert.equal(timed.state, 'paused');
  assert.match(timed.reason, /time limit/);

  const other = await open(t, hang);
  const held = await start(other.code, await repository(t, project));
  await assert.rejects(
    act(other.code, 'start', { project: held.id, goal: 'x', ...model }),
    /running/,
  );
  await act(other.code, 'stop', { task: held.task });
  assert.equal((await settle(other.code, held.task)).state, 'stopped');
});

test('a task stops even when its state cannot be saved', async (t) => {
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
  await rm(dir, { recursive: true, force: true });
  await code.close();
  assert.ok(stopped);
});

test('a stop while the copy is being made is not lost', async (t) => {
  const root = await repository(t, project);
  const fake = scripted(async () => {});
  const { code } = await open(t, fake.reply);
  const { project: id } = await act<{ project: string }>(code, 'add', { path: root });
  const started = act<{ task: string }>(code, 'start', { project: id, goal: 'x', ...model });
  const [{ id: task }] = (await act<CodeState>(code, 'state')).projects[0].tasks;
  await act(code, 'stop', { task });
  await started;
  assert.equal((await view(code, task)).state, 'stopped');
  assert.equal(fake.prompts.length, 0);
  await act(code, 'remove-task', { task });
  assert.equal(git(root, 'worktree', 'list').trim().split('\n').length, 1);
});

test('a task goes on after the app was closed', async (t) => {
  const root = await repository(t, project);
  let written!: () => void;
  const wrote = new Promise<void>((resolve) => (written = resolve));
  const first: CodeReply = async (_input, tools, signal) => {
    await tools.call('create_file', { path: 'half.txt', content: 'half\n' });
    written();
    return new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(new Error('aborted'))),
    );
  };
  const before = await open(t, first);
  const { task } = await start(before.code, root);
  await wrote;
  await assert.rejects(act(before.code, 'accept', { task }), /Stop the task first/);
  await before.code.close();
  const fake = scripted(async (call) => {
    assert.match(await call('read_file', { path: 'half.txt' }), /half/);
  });
  const after = await open(t, fake.reply, before.dir);
  const shown = await view(after.code, task);
  assert.equal(shown.state, 'interrupted');
  assert.deepEqual(
    shown.changes.map(({ path }) => path),
    ['half.txt'],
  );
  await act(after.code, 'continue', { task, ...model });
  assert.equal((await settle(after.code, task)).state, 'review');
  await act(after.code, 'finish', { task });
  assert.equal((await view(after.code, task)).state, 'done');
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
  const { id, task } = await start(code, root);
  const asked: string[] = [];
  for (;;) {
    const now = await view(code, task);
    if (now.ask) {
      asked.push(now.ask.command!);
      const answer =
        now.ask.command === 'node ok.js' ? (now.ask.remember ? 'project' : 'once') : 'no';
      await act(code, 'answer', { task, ask: now.ask.id, answer });
    } else if (now.state === 'review') break;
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
  const { id, task } = await start(code, root);
  const done = await settle(code, task);
  const [server] = done.processes;
  assert.equal(server.state, 'running', answer);
  assert.match(server.url!, /^http:\/\/localhost:\d+$/);
  assert.doesNotMatch(server.output, /\x1b/);
  assert.equal(await (await fetch(server.url!)).text(), 'hi');
  await act(code, 'stop-process', { process: server.id });
  await assert.rejects(fetch(server.url!));
  await act(code, 'restart-process', { process: server.id });
  let again: CodeTask;
  do {
    await new Promise((resolve) => setTimeout(resolve, 50));
    again = await view(code, task);
  } while (!again.processes[0].url);
  const url = again.processes[0].url!;
  await act(code, 'remove', { project: id });
  await assert.rejects(fetch(url));
});

test('a cloud model needs a yes, and odd folders and assistants are refused', async (t) => {
  const root = await repository(t, project);
  const { code, dir } = await open(t, scripted(async () => {}).reply);
  const { project: id } = await act<{ project: string }>(code, 'add', { path: root });
  const body = { project: id, goal: 'x', model: 'm', agent: 'Niko' };
  await assert.rejects(act(code, 'start', { ...body, provider: 'openai' }), /Allow sending/);
  await assert.rejects(act(code, 'start', { ...body, provider: 'hermes' }), /cannot use/);
  await assert.rejects(act(code, 'add', { path: '/' }), /one project/);
  await assert.rejects(act(code, 'add', { path: process.env.HOME! }), /one project/);
  await assert.rejects(act(code, 'constructor'), /Unknown step/);
  await act(code, 'allow-provider', { project: id, provider: 'openai' });
  const { task } = await act<{ task: string }>(code, 'start', {
    ...body,
    provider: 'openai',
    apiKey: 'sk-test-not-real',
  });
  await settle(code, task);
  assert.doesNotMatch(await readFile(join(dir, 'state.json'), 'utf8'), /sk-test/);
});

test('rounds are compared by how much still fails', () => {
  assert.equal(failures('ℹ pass 1\nℹ fail 3', 1), 3);
  assert.equal(failures('2 failed, 5 passed', 1), 2);
  assert.equal(failures('boom', 1), 1);
  assert.equal(failures('', 0), 0);
});

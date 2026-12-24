import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ToolAccess } from '../providers/registry.js';
import { createFolders, type FolderReply, type FolderRun, type FolderView } from './folders.js';
import { folder, repository, write } from './fixtures.js';

type Agent = (call: ToolAccess['call']) => Promise<unknown>;

async function setup(t: TestContext, { git = true, sandbox = true } = {}) {
  const files = { 'a.txt': 'one\n', '.env': 'KEY=secret\n', '.gitignore': '.env\n' };
  const project = git ? await repository(t, files) : await folder(t, files);
  const data = await folder(t);
  const inputs: string[] = [];
  let agent: Agent = async () => {};
  const reply: FolderReply = async (input, tools) => {
    inputs.push(JSON.stringify(input));
    await agent(tools.call);
    return { text: 'Done.' };
  };
  const folders = createFolders({ dir: join(data, 'folders'), appData: data, reply, sandbox });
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

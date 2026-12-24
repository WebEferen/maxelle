import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { localAddress, plainOutput, runOnce, supervise, tail } from './processes.js';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function until(check: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    assert.ok(Date.now() < end, 'It did not happen in time.');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
/** A program that starts another and prints both ids. */
const family = `const { spawn } = require('child_process');
const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], { stdio: 'ignore' });
console.log('ids', process.pid, child.pid);
setInterval(() => {}, 1000);`;
const ids = (text: string) => /ids (\d+) (\d+)/.exec(text)!.slice(1).map(Number);
const spec = (script: string) => ({
  command: process.execPath,
  args: ['-e', script],
  cwd: tmpdir(),
  env: {},
});

test('stopping ends a program and what it started', async () => {
  let text = '';
  const child = supervise(spec(family), (more) => (text += more));
  await until(() => /ids \d+ \d+/.test(text));
  const found = ids(text);
  assert.ok(found.every(alive));
  child.stop();
  await child.exited;
  await until(() => !found.some(alive));
});

test('what a program leaves running goes when it ends', async () => {
  let text = '';
  const child = supervise(
    spec(family + '\nsetTimeout(() => process.exit(0), 300);'),
    (more) => (text += more),
  );
  await until(() => /ids \d+ \d+/.test(text));
  await child.exited;
  await until(() => !ids(text).some(alive));
});

test('nothing stays when the runtime is killed', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'mx-orphan-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 10 }));
  const module = pathToFileURL(fileURLToPath(new URL('./processes.js', import.meta.url))).href;
  const runtime = join(folder, 'runtime.mjs');
  await writeFile(
    runtime,
    `const { supervise } = await import(${JSON.stringify(module)});
supervise(${JSON.stringify(spec(family))}, (text) => process.stdout.write(text));
setInterval(() => {}, 1000);`,
  );
  const parent = spawn(process.execPath, [runtime], { stdio: ['ignore', 'pipe', 'inherit'] });
  let text = '';
  parent.stdout.on('data', (chunk) => (text += chunk));
  await until(() => /ids \d+ \d+/.test(text));
  const found = ids(text);
  parent.kill('SIGKILL');
  await until(() => !found.some(alive));
});

test('a program that is only starting does not outlive a stop', async (t) => {
  if (process.platform === 'win32' && !process.env.MAXELLE_CONTROL_BIN)
    return t.skip('Windows needs the program of the app for this.');
  const folder = await mkdtemp(join(tmpdir(), 'mx-late-'));
  t.after(() => rm(folder, { recursive: true, force: true, maxRetries: 10 }));
  await writeFile(
    join(folder, 'leaf.cjs'),
    "require('fs').writeFileSync('pid-' + process.pid, ''); setInterval(() => {}, 1000);",
  );
  // Through a shell, as npm starts the scripts of a project.
  const starter = "require('child_process').spawn('node leaf.cjs', { shell: true });";
  const env = {
    PATH: dirname(process.execPath) + delimiter + (process.env.PATH ?? ''),
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  };
  for (const ms of [60, 120, 180, 260, 400]) {
    const child = supervise({ ...spec(starter), cwd: folder, env }, () => {});
    await new Promise((resolve) => setTimeout(resolve, ms));
    child.stop();
    await child.exited;
  }
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const left = (await readdir(folder)).flatMap((name) => /^pid-(\d+)$/.exec(name)?.[1] ?? []);
  assert.deepEqual(left.map(Number).filter(alive), []);
});

test('output is bounded and plain', async () => {
  const flood = await runOnce(
    (output) =>
      supervise(spec(`process.stdout.write('start\\n' + 'x'.repeat(3e6) + '\\nthe end')`), output),
    new AbortController().signal,
    20_000,
  );
  assert.equal(flood.code, 0);
  assert.ok(flood.output.length < 25_000);
  assert.match(flood.output, /^start/);
  assert.match(flood.output, /the end$/);
  const kept = tail(1000);
  kept.add('y'.repeat(5000));
  assert.equal(kept.text().length, 1000);
  assert.equal(
    plainOutput('\x1b[32mok\x1b[0m\r\n10%\r90%\n\x1b]8;;http://x\x07link\x1b]8;;\x07\u202e!\x00'),
    'ok\n90%\nlink!',
  );
  const slow = await runOnce(
    (output) => supervise(spec('setInterval(() => {}, 1000)'), output),
    new AbortController().signal,
    200,
  );
  assert.ok(slow.timedOut);
});

test('only an address on this computer is offered', () => {
  assert.equal(localAddress('Local: http://localhost:5173/.'), 'http://localhost:5173/');
  assert.equal(localAddress('on http://0.0.0.0:8000'), 'http://localhost:8000');
  assert.equal(localAddress('http://evil.test:80 http://127.0.0.1:47831/v1'), undefined);
});

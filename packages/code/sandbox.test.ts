import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { cleanEnvironment, profile, sandboxed, sandboxProgram } from './sandbox.js';

test('the sandbox holds', { skip: !sandboxed() && 'macOS only' }, async (t) => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'mx-box-')));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 10 }));
  const [copy, temp, project, data, home, other] = [
    'copy',
    'temp',
    'project',
    'data',
    'home',
    'other',
  ].map((name) => join(base, name));
  for (const folder of [copy, temp, join(temp, 'home'), join(project, '.git'), data, other])
    await mkdir(folder, { recursive: true });
  const hidden = [
    '.ssh/id',
    'keys/recall.txt',
    '.stripe/config.toml',
    '.cargo/credentials.toml',
  ].map((name) => join(home, name));
  const tool = join(home, '.cargo', 'bin', 'tool');
  for (const path of [...hidden, tool]) await mkdir(join(path, '..'), { recursive: true });
  await writeFile(tool, 'tool');
  for (const path of [...hidden, join(data, 'token'), join(project, '.env')])
    await writeFile(path, 'secret');
  await writeFile(join(project, '.git', 'config'), 'config');
  const walls = profile({
    copy,
    temp,
    project,
    git: join(project, '.git'),
    data,
    home,
    network: false,
  });
  const run = (script: string) =>
    new Promise<{ code: number; out: string }>((resolve) => {
      execFile(
        sandboxProgram,
        ['-p', walls, process.execPath, '-e', script],
        { cwd: copy, env: cleanEnvironment(copy, temp), timeout: 30_000 },
        (error, stdout, stderr) =>
          resolve({ code: error ? 1 : 0, out: String(stdout) + String(stderr) }),
      );
    });
  const write = (path: string) => `require('fs').writeFileSync(${JSON.stringify(path)}, 'x')`;
  const read = (path: string) =>
    `process.stdout.write(require('fs').readFileSync(${JSON.stringify(path)}, 'utf8'))`;

  assert.equal((await run(write(join(copy, 'made')))).code, 0);
  assert.equal(await readFile(join(copy, 'made'), 'utf8'), 'x');
  assert.match((await run(write(join(other, 'made')))).out, /EPERM/);
  assert.match((await run(write(join(project, 'made')))).out, /EPERM/);
  assert.match((await run(write(join(project, '.git', 'config')))).out, /EPERM/);
  assert.equal((await run(read(tool))).out, 'tool');
  for (const path of [...hidden, join(data, 'token'), join(project, '.env')])
    assert.match((await run(read(path))).out, /EPERM/, path);
  assert.equal((await run(read(join(project, '.git', 'config')))).out, 'config');

  const connect = (port: number, host: string) =>
    `require('net').connect(${port}, ${JSON.stringify(host)}).on('connect', () => { console.log('open'); process.exit() }).on('error', (e) => console.log(e.code))`;
  assert.match((await run(connect(443, '1.1.1.1'))).out, /EPERM/);
  const server = createServer((socket) => socket.end()).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));
  assert.match(
    (await run(connect((server.address() as AddressInfo).port, '127.0.0.1'))).out,
    /open/,
  );
  assert.match((await run(connect(47831, '127.0.0.1'))).out, /EPERM/);
  // Another program's process cannot be ended.
  assert.match((await run(`process.kill(${process.pid}, 0)`)).out, /EPERM/);
});

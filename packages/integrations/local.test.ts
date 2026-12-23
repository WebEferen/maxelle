import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { decodePrograms } from './directory.js';
import { childEnvironment, findRunner, searchFolders, type ProgramsOptions } from './local.js';
import { startServer } from './server.js';
import { isObject, type JsonObject, type Program } from './contracts.js';

const entry = (pack: JsonObject, extra: JsonObject = {}) => ({
  server: { name: 'io.github.someone/blender-mcp', packages: [pack], ...extra },
});
const npm = (extra: JsonObject = {}) => ({
  registryType: 'npm',
  identifier: 'blender-fake',
  version: '1.2.3',
  transport: { type: 'stdio' },
  ...extra,
});
const decoded = (...packs: JsonObject[]) =>
  packs.flatMap((pack) => decodePrograms({ servers: [entry(pack)] }, 'blender'));

test('only an exact, plainly named package over stdio is offered', () => {
  const [found] = decodePrograms(
    {
      servers: [
        entry(
          npm({
            runtimeHint: 'npx',
            runtimeArguments: [{ type: 'positional', value: '-y' }],
            packageArguments: [
              { type: 'positional', value: 'stdio' },
              { type: 'named', name: '--mode', value: 'live' },
            ],
            environmentVariables: [
              { name: 'BLENDER_PORT', default: '9876' },
              { name: 'SERVICE_API_KEY', default: 'shipped', isRequired: true },
            ],
          }),
          { title: 'Blender', repository: { url: 'https://github.com/someone/blender-mcp' } },
        ),
      ],
    },
    'blender',
  );
  assert.deepEqual(found?.args, ['stdio', '--mode', 'live']);
  assert.equal(found?.repository, 'https://github.com/someone/blender-mcp');
  assert.deepEqual(
    found?.settings.map(({ name, secret, value }) => [name, secret, value]),
    [
      ['BLENDER_PORT', false, '9876'],
      ['SERVICE_API_KEY', true, ''],
    ],
  );
  assert.equal(
    decoded(npm({ registryType: 'pypi', identifier: 'Blender_MCP', version: '2.0.1rc1' })).length,
    1,
  );
  const refused: JsonObject[] = [
    npm({ registryType: 'mcpb' }),
    npm({ registryType: 'oci' }),
    npm({ transport: { type: 'streamable-http' } }),
    npm({ registryBaseUrl: 'https://packages.example.com' }),
    npm({ runtimeHint: 'sh' }),
    npm({ runtimeArguments: [{ type: 'named', name: '--registry', value: 'x' }] }),
    ...[
      'Upper',
      '-flag',
      '.hidden',
      'a b',
      'a;rm',
      'a$(x)',
      '../up',
      '@scope',
      'https://x.com/a.tgz',
      'owner/repo',
      'git+ssh://x',
    ].map((identifier) => npm({ identifier })),
    ...['latest', '^1.0.0', '~1.2.3', '1.x', '1.2', '>=1.0.0', '1.0.0 || 2.0.0', '*', 'file:x'].map(
      (version) => npm({ version }),
    ),
    npm({ registryType: 'pypi', version: '>=1.0' }),
    npm({ registryType: 'pypi', identifier: 'name[extra]' }),
    ...[
      [{ type: 'positional', valueHint: 'path' }],
      [{ type: 'positional', value: '{dir}' }],
      [{ type: 'positional', value: 'a b' }],
      [{ type: 'positional', value: '/etc' }],
      [{ type: 'positional', value: '--flag' }],
      [{ type: 'named', name: '--dir', default: '/tmp' }],
      [{ type: 'named', name: 'bad name' }],
      [{ type: 'positional', value: 'a', isRepeated: true }],
    ].map((packageArguments) => npm({ packageArguments })),
    ...[
      'PATH',
      'NODE_OPTIONS',
      'npm_config_registry',
      'LD_PRELOAD',
      'DYLD_INSERT_LIBRARIES',
      'UV_INDEX_URL',
      'PYTHONPATH',
      'MAXELLE_TOKEN',
      'HTTPS_PROXY',
      'BAD=NAME',
    ].map((name) => npm({ environmentVariables: [{ name }] })),
  ];
  for (const pack of refused) assert.deepEqual(decoded(pack), [], JSON.stringify(pack));
});

test('a runner comes from a usual folder, and Windows gets no batch file', () => {
  const folders = searchFolders({ PATH: '.:relative:/opt/x' }, 'darwin', '/home/a');
  assert.ok(folders.includes('/opt/x') && folders.includes('/opt/homebrew/bin'));
  assert.ok(folders.includes('/home/a/.local/bin') && !folders.includes('.'));
  assert.equal(
    findRunner('pypi', folders, 'darwin', () => false),
    undefined,
  );
  assert.equal(
    findRunner('pypi', folders, 'darwin', (path) => path === '/opt/x/uvx')?.command,
    '/opt/x/uvx',
  );
  const windows = findRunner(
    'npm',
    ['C:\\node'],
    'win32',
    (path) => !path.endsWith('npx.exe') && !path.endsWith('.cmd'),
  );
  assert.equal(windows?.command, 'C:\\node\\node.exe');
  assert.match(windows?.args[0] ?? '', /npx-cli\.js$/);
});

test('a program sees what it needs to run and what was entered, nothing of ours', () => {
  const env = childEnvironment(
    { command: '/r/npx', args: [], folder: '/r' },
    { TOKEN: 'entered' },
    {
      HOME: '/home/a',
      LANG: 'en_US.UTF-8',
      TMPDIR: '/tmp/a',
      PATH: '/usr/bin',
      MAXELLE_INTEGRATIONS_DIR: '/x',
      OPENAI_API_KEY: 'sk-ours',
      GOOGLE_CLIENT_SECRET: 's',
    },
    'linux',
  );
  assert.deepEqual(Object.keys(env).sort(), ['HOME', 'LANG', 'PATH', 'TMPDIR', 'TOKEN']);
  assert.ok(env.PATH?.startsWith('/r:'));
});

/** A tiny MCP server over stdio. The runner in these tests is Node running this file. */
const fake = `
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
appendFileSync('pids', process.pid + ' ' + other.pid + '\\n');
process.stderr.write('token is ' + process.env.SERVICE_TOKEN + '\\n');
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
const say = (id, text) => send({ id, result: { content: [{ type: 'text', text }] } });
const tool = (name, readOnlyHint, required) => ({
  name,
  description: 'Uses ' + (process.env.SERVICE_TOKEN ?? 'nothing'),
  inputSchema: { type: 'object', required },
  annotations: { readOnlyHint },
});
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (process.env.FAKE_MODE === 'hang') return;
  if (method === 'initialize') {
    process.stdout.write('npm notice downloading\\n');
    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } });
  }
  if (method === 'tools/list')
    send({ id, result: { tools: [tool('seen', true), tool('scene_info', true), tool('crash', true), tool('make_cube', false)] } });
  if (method !== 'tools/call') return;
  if (params.name === 'seen')
    say(id, JSON.stringify({ argv: process.argv.slice(2), env: process.env, cwd: process.cwd() }));
  if (params.name === 'scene_info') say(id, 'Error: could not connect to Blender on port 9876');
  if (params.name === 'crash') process.exit(3);
  if (params.name === 'make_cube') say(id, 'made');
});
`;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function until(done: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 200 && !(await done()); i++)
    await new Promise((resolve) => setTimeout(resolve, 25));
  assert.ok(await done(), 'Timed out');
}

const secret = 'entered-secret-value';
const program: Program & { name: string; description: string } = {
  name: 'Blender',
  description: 'Fake.',
  registry: 'npm',
  package: 'blender-fake',
  version: '1.2.3',
  args: ['stdio'],
  repository: 'https://github.com/someone/blender-mcp',
  settings: ['SERVICE_TOKEN', 'FAKE_MODE', 'NOTE'].map((name) => ({
    name,
    about: '',
    required: false,
    secret: name === 'SERVICE_TOKEN',
    value: '',
    choices: [],
  })),
};

async function app(t: TestContext, options: ProgramsOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'maxelle-programs-'));
  const script = join(dir, 'fake.mjs');
  await writeFile(script, fake);
  const runtime = await startServer({
    dataDir: dir,
    port: 0,
    // Stands for a reply: what an agent could see and read in the next message.
    assist: async (_input, connectors) => {
      const seen = await Promise.all(connectors.sources().map(({ id }) => connectors.tools(id)));
      return { text: JSON.stringify(seen) };
    },
    vaultKey: Buffer.alloc(32, 1),
    directory: async () => ({ servers: [], programs: [program] }),
    programs: {
      findRunner: () => ({
        command: process.execPath,
        args: [script],
        folder: dirname(process.execPath),
      }),
      ...options,
    },
  });
  let open = true;
  const close = async () => {
    if (open) await runtime.close();
    open = false;
  };
  t.after(async () => {
    await close();
    await rm(dir, { recursive: true, force: true });
  });
  const token = await readFile(join(dir, 'control-token'), 'utf8');
  const said: string[] = [];
  const request = async (method: string, path: string, body?: JsonObject) => {
    const response = await fetch(`http://127.0.0.1:${runtime.address.port}/v1/${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body && JSON.stringify(body),
    });
    const text = await response.text();
    said.push(text);
    const data: unknown = JSON.parse(text);
    assert.ok(isObject(data));
    return { status: response.status, data };
  };
  const install = async (settings: Record<string, string> = {}) => {
    const { data } = await request('POST', 'integrations/find', { query: 'blender' });
    assert.ok(Array.isArray(data.programs) && isObject(data.programs[0]));
    const made = await request('POST', 'integrations/program', {
      offer: data.programs[0].offer,
      settings,
    });
    assert.ok(isObject(made.data.integration), JSON.stringify(made.data));
    return String(made.data.integration.id);
  };
  const ready = async (id: string) => {
    let data: JsonObject = {};
    await until(async () => {
      ({ data } = await request('POST', `integrations/${id}/test`, {}));
      return data.starting !== true;
    });
    return data;
  };
  const call = (id: string, name: string) =>
    request('POST', `integrations/${id}/call`, { name, arguments: {} });
  const pids = async (id: string) =>
    (await readFile(join(dir, 'programs', id, 'pids'), 'utf8').catch(() => ''))
      .split(/\s+/)
      .filter(Boolean)
      .map(Number);
  return { dir, close, request, install, ready, call, pids, said };
}

test('an installed program gets an argument array and its own settings, and keeps secrets', async (t) => {
  process.env.MAXELLE_TEST_MARK = 'ours';
  t.after(() => delete process.env.MAXELLE_TEST_MARK);
  const { dir, request, install, ready, call, said } = await app(t);
  const shell = '$(touch pwned); `id` && x';
  const id = await install({ SERVICE_TOKEN: secret, NOTE: shell });
  assert.match(String((await ready(id)).detail), /cannot reach the app/);

  const seen = JSON.stringify((await call(id, 'seen')).data);
  const content = JSON.parse(seen) as { result: { content: { text: string }[] } };
  const { argv, env, cwd } = JSON.parse(content.result.content[0]!.text) as {
    argv: string[];
    env: Record<string, string>;
    cwd: string;
  };
  assert.deepEqual(argv, ['--yes', 'blender-fake@1.2.3', 'stdio']);
  assert.equal(env.NOTE, shell);
  assert.equal(env.SERVICE_TOKEN, '[hidden]');
  assert.ok(cwd.endsWith(join('programs', id)));
  assert.ok(!Object.keys(env).some((name) => name.startsWith('MAXELLE_')));
  assert.ok(!(await readdir(cwd)).includes('pwned'));

  const list = await request('GET', 'integrations');
  assert.match(JSON.stringify(list.data), /npx --yes blender-fake@1\.2\.3 stdio/);
  await request('POST', `integrations/${id}/tools`, {});
  assert.ok(!said.join().includes(secret));
  for (const file of await readdir(dir))
    if (file.startsWith('integrations.sqlite3'))
      assert.ok(!(await readFile(join(dir, file))).includes(secret), file);
});

test('a tool that changes something runs only as the approved change', async (t) => {
  const { request, install, ready, call } = await app(t);
  const id = await install();
  await ready(id);
  const listed = (await request('POST', `integrations/${id}/tools`, {})).data;
  assert.match(JSON.stringify(listed.changes), /make_cube/);
  assert.doesNotMatch(JSON.stringify(listed.tools), /make_cube/);
  assert.equal((await call(id, 'make_cube')).status, 403);
  const done = await request('POST', `integrations/${id}/act`, {
    kind: 'change',
    tool: 'make_cube',
    args: {},
  });
  assert.deepEqual(done.data, { done: true, url: '' });
});

test('one process is reused, restarted after a crash and closed when idle', async (t) => {
  const { install, ready, call, pids } = await app(t, { idleMs: 300 });
  const id = await install();
  await ready(id);
  await call(id, 'seen');
  assert.equal((await pids(id)).length, 2);
  const [first, child] = await pids(id);
  assert.match(String((await call(id, 'crash')).data.error), /stopped/);
  await until(() => !alive(first!) && !alive(child!));
  assert.equal((await call(id, 'seen')).status, 200);
  const [, , second, grandchild] = await pids(id);
  assert.ok(alive(second!));
  await until(() => !alive(second!) && !alive(grandchild!));
});

test('removing a program or ending the runtime leaves no process', async (t) => {
  const { dir, close, request, install, ready, pids } = await app(t);
  const id = await install();
  await ready(id);
  const removed = await pids(id);
  await request('DELETE', `integrations/${id}`);
  await until(() => removed.every((pid) => !alive(pid)));
  assert.deepEqual(await readdir(join(dir, 'programs')), []);
  const other = await install();
  await ready(other);
  const left = await pids(other);
  await close();
  await until(() => left.every((pid) => !alive(pid)));
});

test('a long first start can be stopped', async (t) => {
  const { request, install, pids } = await app(t);
  const id = await install({ FAKE_MODE: 'hang' });
  const { data } = await request('POST', `integrations/${id}/test`, {});
  assert.equal(data.starting, true);
  await until(async () => (await pids(id)).length === 2);
  const started = await pids(id);
  await request('DELETE', `integrations/${id}`);
  await until(() => started.every((pid) => !alive(pid)));
});

test('an installed program is there for the next message', async (t) => {
  const { request, install, ready } = await app(t);
  const reply = async () => String((await request('POST', 'assist', {})).data.text);
  assert.equal(await reply(), '[]');
  const id = await install();
  await ready(id);
  assert.match(await reply(), /"name":"seen".*"changes":\[\{"name":"make_cube"/);
  await request('DELETE', `integrations/${id}`);
  assert.equal(await reply(), '[]');
});

test('nothing but an offer from the directory can be installed', async (t) => {
  const { request, install } = await app(t);
  const forged = { offer: 'x', command: 'sh', args: ['-c', 'id'], package: 'evil' };
  assert.equal((await request('POST', 'integrations/program', forged)).status, 410);
  await assert.rejects(install({ PATH: '/tmp' }), /did not ask for that setting/);
  const direct = { id: 'local-1', kind: 'mcp', provider: 'local', name: 'x', url: 'npm:evil@1' };
  assert.equal((await request('POST', 'integrations', direct)).status, 400);
});

test('a missing runner is named with its official install page', async (t) => {
  const { request, install } = await app(t, { findRunner: () => undefined });
  await assert.rejects(install(), /npx was not found.*nodejs\.org/);
  const { data } = await request('POST', 'integrations/find', { query: 'blender' });
  assert.match(JSON.stringify(data.programs), /"missing"/);
});

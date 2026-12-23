import assert from 'node:assert/strict';
import test from 'node:test';
import { extractConnect, type Message } from '@maxelle/core';
import type { FoundProgram } from '@maxelle/integrations/contracts';
import { Connects, type ConnectProgress } from './connects.js';
import { linkProgram, type Request } from './link-service.js';
import { connectCard } from './views/connect-card.js';

const program: FoundProgram = {
  offer: 'abc',
  name: 'Blender',
  description: 'Controls Blender.',
  registry: 'npm',
  package: 'blender-fake',
  version: '1.2.3',
  args: [],
  command: 'npx --yes blender-fake@1.2.3',
  repository: 'https://github.com/someone/blender-mcp',
  settings: [
    { name: 'API_KEY', about: 'Your key', required: true, secret: true, value: '', choices: [] },
  ],
};
const message = {
  id: 'm',
  connect: { state: 'offered', service: 'Blender', url: '' },
} as Message;
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('a reply only names a service, and finding one installs nothing', async () => {
  const { connect } = extractConnect(
    'Setting it up.\n```maxelle-connect\n{"service":"Blender","command":"sh","package":"evil","env":{"A":"b"}}\n```',
  );
  assert.deepEqual(connect, { service: 'Blender', url: '' });
  const calls: string[] = [];
  const connects = new Connects({
    request: async (method, path) => {
      calls.push(method + ' ' + path);
      return method === 'GET'
        ? { catalog: [], integrations: [] }
        : { servers: [], programs: [program] };
    },
    commit: async () => {},
    changed: () => {},
    installed: () => {},
  });
  connects.start('r', 'm', connect!);
  await settle();
  await connects.action('connect-pick', 'm:0');
  assert.equal(connects.of('m')?.phase, 'ready');
  assert.deepEqual(calls, ['GET /v1/integrations', 'POST /v1/integrations/find']);
});

test('the card shows all of a program before the one button that installs it', () => {
  const now: ConnectProgress = {
    phase: 'ready',
    options: [],
    takesKey: false,
    text: '',
    target: { provider: 'local', name: 'Blender', url: '' },
    program,
  };
  const card = connectCard(message, now);
  for (const part of [
    'blender-fake 1.2.3',
    'npm',
    program.repository,
    program.command,
    'API_KEY',
    'same access as your own programs',
    'has not checked it',
    'type="password"',
    '>Install<',
  ])
    assert.ok(card.includes(part), part);
  const missing = connectCard(message, {
    ...now,
    program: { ...program, missing: { runner: 'npx', url: 'https://nodejs.org/en/download' } },
  });
  assert.match(missing, /npx was not found/);
  assert.doesNotMatch(missing, />Install</);
  const working = connectCard(message, { ...now, phase: 'working', text: 'Downloading' });
  assert.match(working, /data-action="connect-stop"/);
});

test('stopping or failing takes a new program away again', async () => {
  const calls: string[] = [];
  let existed = false;
  const request: Request = async (method, path) => {
    calls.push(method + ' ' + path);
    if (path.endsWith('/test')) return { ok: false, starting: true, detail: 'Starting' };
    const integration = {
      id: 'local-1',
      name: 'Blender',
      kind: 'mcp',
      provider: 'local',
      url: 'npm:blender-fake@1.2.3',
      hasToken: false,
      webhookPath: null,
    };
    return method === 'POST' ? { integration, existed } : { removed: true };
  };
  const stopped = () => {
    let asked = 0;
    return linkProgram(request, 'abc', {}, { starting() {}, cancelled: () => asked++ > 1 });
  };
  await assert.rejects(stopped(), /Stopped/);
  assert.equal(calls.at(-1), 'DELETE /v1/integrations/local-1');
  calls.length = 0;
  existed = true;
  await assert.rejects(stopped(), /Stopped/);
  assert.ok(!calls.some((call) => call.startsWith('DELETE')));
});

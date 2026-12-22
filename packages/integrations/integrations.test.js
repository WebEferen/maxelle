import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { ApiError } from './errors.js';
import { startServer } from './server.js';
import { isPublicAddress, mcpOperation, openMcpClient } from './mcp.js';
import { checkUrl } from './catalog.js';

async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'jinx-test-'));
  let runtime, base;
  async function start() {
    runtime = await startServer({ dataDir: dir, port: 0, ...options });
    base = `http://127.0.0.1:${runtime.address.port}`;
  }
  await start();
  const token = await readFile(join(dir, 'control-token'), 'utf8');
  t.after(async () => {
    await runtime.close();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    dir,
    token,
    base: () => base,
    restart: async () => {
      await runtime.close();
      await start();
    },
    request: async (method, path, body, headers = {}) => {
      const response = await fetch(base + path, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, data: await response.json() };
    },
  };
}

test('real loopback HTTP accepts only signed webhook bytes, deduplicates across restarts, and retains no raw body', async (t) => {
  const app = await fixture(t);
  assert.equal(
    (await stat(join(app.dir, 'control-token'))).mode & 0o777,
    process.platform === 'win32' ? (await stat(join(app.dir, 'control-token'))).mode & 0o777 : 0o600,
  );
  assert.equal((await fetch(app.base() + '/v1/integrations')).status, 401);
  assert.equal(
    (await app.request('GET', '/v1/integrations', undefined, { Origin: 'https://example.com' })).status,
    403,
  );
  const input = { id: 'gh-hook', kind: 'github-webhook', name: 'Inbox', provider: 'github-webhook' };
  const { data: created } = await app.request('POST', '/v1/integrations', input);
  assert.equal(created.integration.webhookPath, '/hooks/gh-hook');
  assert.ok(created.webhookSecret.length > 32);
  assert.equal((await app.request('POST', '/v1/integrations', input)).data.webhookSecret, undefined);
  assert.equal((await app.request('POST', '/v1/integrations/gh-hook/test', {})).data.ok, false);
  const raw =
    '{"action":"opened", "repository":{"full_name":"team/jinx"}, "issue":{"number":11,"body":"RAW_TEXT_SHOULD_NOT_PERSIST"}}';
  const sign = (text) => 'sha256=' + createHmac('sha256', created.webhookSecret).update(text).digest('hex');
  async function post(id, text, signature) {
    return fetch(app.base() + '/hooks/gh-hook', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-GitHub-Delivery': id,
        'X-GitHub-Event': 'issues',
        'X-Hub-Signature-256': signature,
      },
      body: text,
    });
  }
  assert.equal((await post('d1', raw, sign('{}'))).status, 401);
  const first = await post('d1', raw, sign(raw));
  assert.equal(first.status, 202);
  assert.deepEqual(await first.json(), { accepted: true });
  const second = await post('d1', raw, sign(raw));
  assert.deepEqual(await second.json(), { accepted: false });
  await app.restart();
  assert.deepEqual(await (await post('d2', raw, sign(raw))).json(), { accepted: false });
  const events = (await app.request('GET', '/v1/inbox')).data.events;
  assert.equal(events.length, 1);
  assert.equal(events[0].summary, 'team/jinx · issues · opened · #11');
  assert.equal(events[0].deliveryId, 'd1');
  assert.equal((await app.request('POST', '/v1/integrations/gh-hook/test', {})).data.ok, true);
  for (const name of await readdir(app.dir)) {
    const bytes = await readFile(join(app.dir, name));
    assert.ok(!bytes.includes(created.webhookSecret));
    assert.ok(!bytes.includes('RAW_TEXT_SHOULD_NOT_PERSIST'));
  }
  assert.equal((await app.request('DELETE', '/v1/integrations/gh-hook')).data.removed, true);
  assert.equal((await app.request('GET', '/v1/inbox')).data.events.length, 0);
});

test('MCP control uses catalog, enforces selected read tools, never calls on test; bearer is memory-only', async (t) => {
  const calls = [];
  const seenTokens = [];
  const createMcpClient = async (source, token) => {
    seenTokens.push(token);
    return {
      listTools: async () => ({
        tools: [
          { name: 'issue_read', inputSchema: { type: 'object' } },
          { name: 'issue_write', annotations: { readOnlyHint: true }, inputSchema: { type: 'object' } },
        ],
      }),
      callTool: async (args) => {
        calls.push(args);
        return { content: [{ type: 'text', text: 'Issue 42' }] };
      },
      close: async () => {},
    };
  };
  const app = await fixture(t, { createMcpClient });
  const { catalog } = (await app.request('GET', '/v1/integrations')).data;
  assert.ok(catalog.some((p) => p.id === 'microsoft-learn'));
  const input = {
    id: 'gh',
    kind: 'mcp',
    name: 'Repository',
    provider: 'github',
    token: 'example-local-session-token',
  };
  assert.equal((await app.request('POST', '/v1/integrations', input)).data.integration.hasToken, true);
  assert.equal((await app.request('POST', '/v1/integrations/gh/test', {})).data.ok, true);
  assert.deepEqual(
    (await app.request('POST', '/v1/integrations/gh/tools', {})).data.tools.map((t) => t.name),
    ['issue_read'],
  );
  assert.equal((await app.request('POST', '/v1/integrations/gh/call', { name: 'issue_write' })).status, 403);
  assert.equal(calls.length, 0);
  assert.equal(
    (
      await app.request('POST', '/v1/integrations/gh/call', {
        name: 'issue_read',
        arguments: { issue_number: 42 },
      })
    ).data.result.content[0].text,
    'Issue 42',
  );
  assert.equal(calls.length, 1);
  assert.ok(seenTokens.every((token) => token === input.token));
  await app.restart();
  assert.equal((await app.request('GET', '/v1/integrations')).data.integrations[0].hasToken, false);
  assert.equal((await app.request('POST', '/v1/integrations/gh/test', {})).status, 400);
  assert.equal((await app.request('POST', '/v1/integrations/gh/test', { token: input.token })).data.ok, true);
  for (const name of await readdir(app.dir))
    assert.ok(!(await readFile(join(app.dir, name))).includes(input.token));
});

test('custom MCP requires explicit read annotation; network policy limits public HTTPS destinations', async () => {
  for (const address of [
    '127.0.0.1',
    '169.254.169.254',
    '192.168.10.2',
    '10.0.0.1',
    '::1',
    '::ffff:127.0.0.1',
    'fd00::1',
    '2002:7f00:1::1',
  ])
    assert.equal(isPublicAddress(address), false, address);
  assert.equal(isPublicAddress('8.8.8.8'), true);
  assert.equal(isPublicAddress('2606:4700:4700::1111'), true);
  for (const url of [
    'http://example.org',
    'https://127.0.0.1',
    'https://service.local',
    'https://user:pass@example.org',
    'https://example.org/?secret=key',
  ])
    assert.throws(() => checkUrl(url));
  const tools = await mcpOperation({ provider: 'custom' }, '', 'tools', {}, async () => ({
    listTools: async () => ({
      tools: [
        { name: 'read' },
        { name: 'read2', annotations: { readOnlyHint: true } },
        { name: 'destructive', annotations: { readOnlyHint: true, destructiveHint: true } },
      ],
    }),
    close: async () => {},
  }));
  assert.deepEqual(
    tools.tools.map((t) => t.name),
    ['read2'],
  );
});

test('local model endpoint shares authentication, returns only text and redacts provider errors', async (t) => {
  const app = await fixture(t, {
    modelReply: async (body) => {
      if (!body.provider) throw new Error('test-secret');
      return { text: 'A reply', debug: 'private' };
    },
  });
  assert.deepEqual((await app.request('POST', '/v1/models/reply', { provider: 'fixture' })).data, {
    text: 'A reply',
  });
  const error = await app.request('POST', '/v1/models/reply', {});
  assert.equal(error.status, 502);
  assert.ok(!error.data.error.includes('test-secret'));
});

test('new connector manifests appear in the catalog and run through the same HTTP interface', async (t) => {
  const extra = {
    id: 'engineering-wiki',
    name: 'Engineering wiki',
    kind: 'mcp',
    url: 'https://example.org/mcp',
    readOnlyTools: ['fetch_page'],
  };
  const tracker = {
    id: 'tracker',
    name: 'Tracker signals',
    kind: 'webhook',
    verifyAndNormalize({ raw, headers, signingSecret }) {
      const expected = createHmac('sha256', signingSecret).update(raw).digest('hex');
      const signature = headers['x-tracker-signature'];
      if (
        typeof signature !== 'string' ||
        !/^\w{64}$/.test(signature) ||
        !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))
      )
        throw new ApiError(401, 'Invalid tracker signature.');
      return { deliveryId: 'notice-1', details: { type: 'notice', summary: 'Test event' } };
    },
  };
  const app = await fixture(t, {
    connectorManifests: [extra, tracker],
    createMcpClient: async () => ({
      listTools: async () => ({ tools: [{ name: 'fetch_page' }, { name: 'update_page' }] }),
      close: async () => {},
    }),
  });
  const listed = await app.request('GET', '/v1/integrations');
  assert.ok(listed.data.catalog.some((entry) => entry.id === extra.id));
  await app.request('POST', '/v1/integrations', {
    id: 'wiki',
    provider: extra.id,
    kind: 'mcp',
    name: 'Wiki',
  });
  assert.deepEqual(
    (await app.request('POST', '/v1/integrations/wiki/tools', {})).data.tools.map((t) => t.name),
    ['fetch_page'],
  );
  const { webhookSecret } = (
    await app.request('POST', '/v1/integrations', {
      id: 'tracker',
      provider: tracker.id,
      kind: 'webhook',
      name: 'Test webhook',
    })
  ).data;
  const body = '{}';
  const signature = createHmac('sha256', webhookSecret).update(body).digest('hex');
  assert.equal(
    (
      await fetch(app.base() + '/hooks/tracker', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-tracker-signature': signature },
        body,
      })
    ).status,
    202,
  );
  assert.equal((await app.request('GET', '/v1/inbox')).data.events[0].summary, 'Test event');
});

test('SDK 1.x exchanges initialize, notifications/initialized, tools/list and tools/call over Streamable HTTP', async (t) => {
  try {
    await import('@modelcontextprotocol/sdk/client/index.js');
  } catch {
    t.skip('Optional MCP SDK is not installed.');
    return;
  }
  const methods = [];
  const peer = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405);
      res.end();
      return;
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const msg = JSON.parse(raw);
    methods.push(msg.method);
    if (msg.id === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }
    const results = {
      initialize: {
        protocolVersion: msg.params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'integration-test', version: '1' },
      },
      'tools/list': {
        tools: [
          {
            name: 'fetch_page',
            description: 'Read the fixture page.',
            annotations: { readOnlyHint: true },
            inputSchema: { type: 'object', properties: {} },
          },
        ],
      },
      'tools/call': { content: [{ type: 'text', text: 'A real protocol reply' }] },
    };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: results[msg.method] }));
  });
  await new Promise((resolve) => peer.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        peer.close(resolve);
        peer.closeAllConnections();
      }),
  );
  const fixtureUrl = `http://127.0.0.1:${peer.address().port}/mcp`;
  const createMcpClient = (source, token, signal, manifest) =>
    openMcpClient(source, token, signal, manifest, () => (_configured, init) => fetch(fixtureUrl, init));
  const result = await mcpOperation(
    { url: 'https://example.org/mcp', provider: 'custom' },
    '',
    'call',
    { name: 'fetch_page' },
    createMcpClient,
  );
  assert.equal(result.result.content[0].text, 'A real protocol reply');
  assert.deepEqual(methods, ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
});

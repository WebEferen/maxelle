import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { ApiError } from './errors.js';
import { startServer, type ServerOptions } from './server.js';
import { isObject, type JsonObject, type ConnectorDefinition } from './contracts.js';
import {
  isPublicAddress,
  mcpOperation,
  openMcpClient,
  type McpFactory,
  type McpConnection,
} from './mcp.js';
import { checkUrl } from './catalog.js';

function object(value: unknown): JsonObject {
  assert.ok(isObject(value), 'Expected a JSON object');
  return value;
}
function records(value: unknown): JsonObject[] {
  assert.ok(Array.isArray(value), 'Expected a JSON array');
  return value.map(object);
}
function firstText(result: unknown): string {
  const [first] = records(object(result).content);
  assert.ok(
    first && first.type === 'text' && typeof first.text === 'string',
    'Expected MCP text content',
  );
  return first.text;
}
async function fixture(t: TestContext, options: ServerOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'maxelle-test-'));
  const start = () => startServer({ dataDir: dir, port: 0, ...options });
  let runtime = await start();
  const base = () => `http://127.0.0.1:${runtime.address.port}`;
  const token = await readFile(join(dir, 'control-token'), 'utf8');
  t.after(async () => {
    await runtime.close();
    await rm(dir, { recursive: true, force: true });
  });
  return {
    dir,
    token,
    base,
    restart: async () => {
      await runtime.close();
      runtime = await start();
    },
    request: async (
      method: string,
      path: string,
      body?: JsonObject,
      headers: Record<string, string> = {},
    ) => {
      const response = await fetch(base() + path, {
        method,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, data: object(await response.json()) };
    },
  };
}

test('real loopback HTTP accepts only signed webhook bytes, deduplicates across restarts, and retains no raw body', async (t) => {
  const app = await fixture(t);
  assert.equal(
    (await stat(join(app.dir, 'control-token'))).mode & 0o777,
    process.platform === 'win32'
      ? (await stat(join(app.dir, 'control-token'))).mode & 0o777
      : 0o600,
  );
  assert.equal((await fetch(app.base() + '/v1/integrations')).status, 401);
  assert.equal(
    (await app.request('GET', '/v1/integrations', undefined, { Origin: 'https://example.com' }))
      .status,
    403,
  );
  const input = {
    id: 'gh-hook',
    kind: 'github-webhook',
    name: 'Inbox',
    provider: 'github-webhook',
  };
  const { data: created } = await app.request('POST', '/v1/integrations', input);
  assert.equal(object(created.integration).webhookPath, '/hooks/gh-hook');
  const secret = created.webhookSecret;
  assert.ok(typeof secret === 'string' && secret.length > 32);
  assert.equal(
    (await app.request('POST', '/v1/integrations', input)).data.webhookSecret,
    undefined,
  );
  assert.equal((await app.request('POST', '/v1/integrations/gh-hook/test', {})).data.ok, false);
  const raw =
    '{"action":"opened", "repository":{"full_name":"team/maxelle"}, "issue":{"number":11,"body":"RAW_TEXT_SHOULD_NOT_PERSIST"}}';
  const sign = (text: string) =>
    'sha256=' + createHmac('sha256', secret).update(text).digest('hex');
  async function post(id: string, text: string, signature: string) {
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
  const events = records((await app.request('GET', '/v1/inbox')).data.events);
  assert.equal(events.length, 1);
  assert.equal(events[0].summary, 'team/maxelle · issues · opened · #11');
  assert.equal(events[0].deliveryId, 'd1');
  assert.equal((await app.request('POST', '/v1/integrations/gh-hook/test', {})).data.ok, true);
  for (const name of await readdir(app.dir)) {
    const bytes = await readFile(join(app.dir, name));
    assert.ok(!bytes.includes(secret));
    assert.ok(!bytes.includes('RAW_TEXT_SHOULD_NOT_PERSIST'));
  }
  assert.equal((await app.request('DELETE', '/v1/integrations/gh-hook')).data.removed, true);
  assert.equal(records((await app.request('GET', '/v1/inbox')).data.events).length, 0);
});

test('MCP control uses catalog, enforces selected read tools, never calls on test; bearer is memory-only', async (t) => {
  const calls: Parameters<McpConnection['callTool']>[0][] = [];
  const seenTokens: (string | undefined)[] = [];
  const createMcpClient: McpFactory = async (_source, token) => {
    seenTokens.push(token);
    return {
      listTools: async () => ({
        tools: [
          { name: 'issue_read', inputSchema: { type: 'object' } },
          {
            name: 'issue_write',
            annotations: { readOnlyHint: true },
            inputSchema: { type: 'object' },
          },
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
  assert.ok(records(catalog).some((p) => p.id === 'microsoft-learn'));
  const input = {
    id: 'gh',
    kind: 'mcp',
    name: 'Repository',
    provider: 'github',
    token: 'example-local-session-token',
  };
  assert.equal(
    object((await app.request('POST', '/v1/integrations', input)).data.integration).hasToken,
    true,
  );
  assert.equal((await app.request('POST', '/v1/integrations/gh/test', {})).data.ok, true);
  assert.deepEqual(
    records((await app.request('POST', '/v1/integrations/gh/tools', {})).data.tools).map(
      (t) => t.name,
    ),
    ['issue_read'],
  );
  assert.equal(
    (await app.request('POST', '/v1/integrations/gh/call', { name: 'issue_write' })).status,
    403,
  );
  assert.equal(calls.length, 0);
  assert.equal(
    firstText(
      (
        await app.request('POST', '/v1/integrations/gh/call', {
          name: 'issue_read',
          arguments: { issue_number: 42 },
        })
      ).data.result,
    ),
    'Issue 42',
  );
  assert.equal(calls.length, 1);
  assert.ok(seenTokens.every((token) => token === input.token));
  await app.restart();
  assert.equal(
    records((await app.request('GET', '/v1/integrations')).data.integrations)[0]?.hasToken,
    false,
  );
  assert.equal((await app.request('POST', '/v1/integrations/gh/test', {})).status, 400);
  assert.equal(
    (await app.request('POST', '/v1/integrations/gh/test', { token: input.token })).data.ok,
    true,
  );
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
  const tools = await mcpOperation(
    { provider: 'custom', url: 'https://example.org/mcp' },
    '',
    'tools',
    {},
    async () => ({
      listTools: async () => ({
        tools: [
          { name: 'read' },
          { name: 'read2', annotations: { readOnlyHint: true } },
          { name: 'destructive', annotations: { readOnlyHint: true, destructiveHint: true } },
          { name: 'malformed-flags', annotations: { readOnlyHint: true, destructiveHint: 'true' } },
          { name: 'malformed-schema', annotations: { readOnlyHint: true }, inputSchema: [] },
        ],
      }),
      callTool: async () => assert.fail('Listing tools must not execute a remote tool'),
      close: async () => {},
    }),
  );
  assert.ok('tools' in tools);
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
  assert.ok(typeof error.data.error === 'string');
  assert.ok(!error.data.error.includes('test-secret'));
});

test('new connector manifests appear in the catalog and run through the same HTTP interface', async (t) => {
  const extra: ConnectorDefinition = {
    id: 'engineering-wiki',
    name: 'Engineering wiki',
    kind: 'mcp',
    url: 'https://example.org/mcp',
    readOnlyTools: ['fetch_page'],
  };
  const tracker: ConnectorDefinition = {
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
      callTool: async () => assert.fail('Catalog discovery must not execute a remote tool'),
      close: async () => {},
    }),
  });
  const listed = await app.request('GET', '/v1/integrations');
  assert.ok(records(listed.data.catalog).some((entry) => entry.id === extra.id));
  await app.request('POST', '/v1/integrations', {
    id: 'wiki',
    provider: extra.id,
    kind: 'mcp',
    name: 'Wiki',
  });
  assert.deepEqual(
    records((await app.request('POST', '/v1/integrations/wiki/tools', {})).data.tools).map(
      (t) => t.name,
    ),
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
  assert.ok(typeof webhookSecret === 'string');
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
  assert.equal(
    records((await app.request('GET', '/v1/inbox')).data.events)[0]?.summary,
    'Test event',
  );
});

test('SDK 1.x exchanges initialize, notifications/initialized, tools/list and tools/call over Streamable HTTP', async (t) => {
  try {
    await import('@modelcontextprotocol/sdk/client/index.js');
  } catch {
    t.skip('Optional MCP SDK is not installed.');
    return;
  }
  const methods: string[] = [];
  const peer = createServer(async (req, res) => {
    if (req.method !== 'POST') {
      res.writeHead(405);
      res.end();
      return;
    }
    let raw = '';
    req.setEncoding('utf8');
    for await (const value of req) {
      const chunk: unknown = value;
      assert.equal(typeof chunk, 'string');
      raw += chunk;
    }
    const msg = object(JSON.parse(raw));
    assert.ok(typeof msg.method === 'string');
    methods.push(msg.method);
    if (msg.id === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }
    const results: Record<string, JsonObject> = {
      initialize: {
        protocolVersion: isObject(msg.params) ? msg.params.protocolVersion : undefined,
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
    assert.ok(typeof msg.id === 'number' || typeof msg.id === 'string');
    assert.ok(Object.hasOwn(results, msg.method), 'Unexpected MCP request method');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: results[msg.method] }));
  });
  await new Promise<void>((resolve) => peer.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve, reject) => {
        peer.close((error) => (error ? reject(error) : resolve()));
        peer.closeAllConnections();
      }),
  );
  const address = peer.address();
  assert.ok(address && typeof address !== 'string');
  const fixtureUrl = `http://127.0.0.1:${address.port}/mcp`;
  const createMcpClient: McpFactory = (source, token, signal, manifest) =>
    openMcpClient(
      source,
      token,
      signal,
      manifest,
      () => (_configured, init) => fetch(fixtureUrl, init),
    );
  const result = await mcpOperation(
    { url: 'https://example.org/mcp', provider: 'custom' },
    '',
    'call',
    { name: 'fetch_page' },
    createMcpClient,
  );
  assert.ok('result' in result);
  assert.equal(firstText(result.result), 'A real protocol reply');
  assert.deepEqual(methods, [
    'initialize',
    'notifications/initialized',
    'tools/list',
    'tools/call',
  ]);
});

test('the table of a hidden copy is sealed on disk, checked, and goes when deleted', async (t) => {
  const app = await fixture(t, { vaultKey: Buffer.alloc(32, 7) });
  const table = [{ replacement: 'PESEL 1', value: '44051401359' }];
  assert.equal((await app.request('GET', '/v1/hidden/a-1')).data.table, null);
  assert.equal((await app.request('POST', '/v1/hidden/a-1', { table })).status, 200);
  await app.restart();
  assert.deepEqual((await app.request('GET', '/v1/hidden/a-1')).data, { table, durable: true });
  for (const name of await readdir(app.dir))
    assert.ok(!(await readFile(join(app.dir, name))).includes('44051401359'), name);
  for (const bad of [{}, { table: [{ replacement: 'a', value: 'b', extra: 'c' }] }])
    assert.equal((await app.request('POST', '/v1/hidden/a-1', bad)).status, 400);
  const foreign = await app.request('GET', '/v1/hidden/a-1', undefined, {
    Authorization: 'Bearer wrong',
  });
  assert.equal(foreign.status, 401);
  await app.request('DELETE', '/v1/hidden/a-1');
  assert.equal((await app.request('GET', '/v1/hidden/a-1')).data.table, null);
});

test('a second server cannot take a port that is already listening', async (t) => {
  const app = await fixture(t);
  const other = await mkdtemp(join(tmpdir(), 'maxelle-test-'));
  t.after(() => rm(other, { recursive: true, force: true }));
  await assert.rejects(
    () => startServer({ dataDir: other, port: Number(new URL(app.base()).port) }),
    (error: NodeJS.ErrnoException) => error.code === 'EADDRINUSE',
  );
});

test('a table sealed with another key reads as missing and is left where it is', async (t) => {
  const app = await fixture(t, { vaultKey: Buffer.alloc(32, 7) });
  const table = [{ replacement: 'E-mail 1', value: 'jan@example.com' }];
  await app.request('POST', '/v1/hidden/a-1', { table });
  await app.restart();
  const other = await startServer({ dataDir: app.dir, port: 0, vaultKey: Buffer.alloc(32, 8) });
  const response = await fetch(`http://127.0.0.1:${other.address.port}/v1/hidden/a-1`, {
    headers: { Authorization: `Bearer ${app.token}` },
  });
  assert.equal(object(await response.json()).table, null);
  await other.close();
  assert.deepEqual((await app.request('GET', '/v1/hidden/a-1')).data.table, table);
});

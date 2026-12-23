import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openAppleApp } from './apple.js';
import { createConnectorRegistry } from './catalog.js';
import type { McpFactory } from './mcp.js';
import { startServer } from './server.js';

test('an approved act runs its one tool, and an agent still only reads', async (t) => {
  const calls: unknown[] = [];
  const writes = { readOnlyHint: false, destructiveHint: false };
  const createMcpClient: McpFactory = async () => ({
    listTools: async () => ({
      tools: [
        { name: 'search_threads', annotations: { readOnlyHint: true } },
        { name: 'create_draft', annotations: writes },
        { name: 'send_message', annotations: writes },
        { name: 'trash_thread', annotations: writes },
      ],
    }),
    callTool: async (call) => {
      calls.push(call);
      return { structuredContent: { viewUrl: 'https://mail.google.com/mail/#sent/d1' } };
    },
    close: async () => {},
  });
  const dataDir = await mkdtemp(join(tmpdir(), 'maxelle-acts-'));
  const runtime = await startServer({ dataDir, port: 0, createMcpClient });
  t.after(async () => {
    await runtime.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const token = await readFile(join(dataDir, 'control-token'), 'utf8');
  const post = async (path: string, body: object) => {
    const answer = await fetch(`http://127.0.0.1:${runtime.address.port}/v1/integrations${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return { status: answer.status, data: (await answer.json()) as Record<string, unknown> };
  };
  const installed = await post('', {
    id: 'gmail',
    provider: 'gmail',
    kind: 'mcp',
    name: 'Gmail',
    token: 'x',
  });
  assert.equal(installed.status, 200, JSON.stringify(installed.data));
  const mail = { to: ['ana@example.com'], subject: 'Hi\nBcc: x@example.com', body: 'Hello' };
  const refused = async (body: object, status: number, operation = 'act') =>
    assert.equal((await post(`/gmail/${operation}`, body)).status, status, JSON.stringify(body));
  await refused({ name: 'send_message', arguments: mail }, 403, 'call');
  await refused({ ...mail, kind: 'trash_thread' }, 403);
  await refused({ ...mail, kind: 'event', title: 'x' }, 403);
  await refused({ ...mail, kind: 'mail-send', to: [] }, 400);
  await refused({ ...mail, kind: 'mail-send', to: ['a@example.com, b@example.com'] }, 400);
  await refused({ ...mail, kind: 'mail-send', body: ' ' }, 400);
  assert.deepEqual(calls, []);
  const sent = await post('/gmail/act', { ...mail, kind: 'mail-send', name: 'trash_thread' });
  assert.deepEqual(sent.data, { done: true, url: 'https://mail.google.com/mail/#sent/d1' });
  assert.deepEqual(calls, [
    {
      name: 'send_message',
      arguments: { to: mail.to, subject: 'Hi Bcc: x@example.com', body: 'Hello' },
    },
  ]);
  const listed = await post('/gmail/tools', {});
  assert.deepEqual(
    (listed.data.tools as { name: string }[]).map(({ name }) => name),
    ['search_threads'],
  );
});

test('the catalogue says what can be approved, and only for services that can', () => {
  const { catalog } = createConnectorRegistry([], '');
  const acts = (id: string) => catalog.find((entry) => entry.id === id)?.acts;
  assert.deepEqual(acts('gmail'), ['mail-draft', 'mail-send']);
  assert.deepEqual(acts('google-calendar'), ['event']);
  assert.equal(acts('notion'), undefined);
});

test(
  'Mail and Calendar say which of their tools change something',
  { skip: process.platform !== 'darwin' },
  async () => {
    const seen: string[] = [];
    const runner = async (_script: string, [input]: string[]) => {
      seen.push(input);
      return '{"data":{}}';
    };
    const options = { signal: AbortSignal.timeout(1000), timeout: 1000 };
    const mail = openAppleApp('mail', runner);
    const { tools } = (await mail.listTools({}, options)) as {
      tools: { name: string; annotations: { readOnlyHint: boolean } }[];
    };
    assert.deepEqual(
      tools.filter((tool) => !tool.annotations.readOnlyHint).map((tool) => tool.name),
      ['write_mail'],
    );
    const args = { to: 'a@example.com\nb@example.com', cc: '', subject: 'S', body: 'B' };
    await mail.callTool({ name: 'write_mail', arguments: args }, undefined, options);
    assert.deepEqual(JSON.parse(seen[0]), {
      to: ['a@example.com', 'b@example.com'],
      cc: [],
      subject: 'S',
      body: 'B',
    });
  },
);

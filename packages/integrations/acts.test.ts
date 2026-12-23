import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openAppleApp } from './apple.js';
import { createConnectorRegistry } from './catalog.js';
import type { McpFactory, TransportFactory } from './mcp.js';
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
    callTool: async () => assert.fail('Google is asked over its own protocol.'),
    close: async () => {},
  });
  const wanted = {
    type: 'object',
    properties: {
      approval_choice: {
        type: 'string',
        title: 'Send this mail?',
        enum: ['ALLOW_ONCE', 'DENY_ONCE'],
        enumNames: ['Allow once', "Don't allow"],
      },
    },
  };
  const googleTransport: TransportFactory = () => async (_url, init) => {
    const { params } = JSON.parse(String(init?.body)) as { params: Record<string, unknown> };
    const { _meta, ...call } = params;
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('Mcp-Method'), 'tools/call');
    assert.equal(headers.get('Mcp-Name'), call.name);
    assert.match(JSON.stringify(_meta), /"elicitation":\{"form":\{\}\}/);
    calls.push(call);
    const answers = call.inputResponses as
      | { approval_choice: { content: { approval_choice: string } } }
      | undefined;
    const allowed = answers?.approval_choice.content.approval_choice === 'ALLOW_ONCE';
    const result = !answers
      ? {
          resultType: 'input_required',
          requestState: 'opaque',
          inputRequests: {
            approval_choice: { params: { message: '**To** ana', requestedSchema: wanted } },
          },
        }
      : allowed
        ? { structuredContent: { viewUrl: 'https://mail.google.com/mail/#sent/d1' } }
        : { isError: true, content: [{ type: 'text', text: 'UserDeniedAction' }] };
    return new Response(`event: message\ndata: ${JSON.stringify({ id: 1, result })}\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });
  };
  const dataDir = await mkdtemp(join(tmpdir(), 'maxelle-acts-'));
  const runtime = await startServer({ dataDir, port: 0, createMcpClient, googleTransport });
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
  const call = {
    name: 'send_message',
    arguments: { to: mail.to, subject: 'Hi Bcc: x@example.com', body: 'Hello' },
  };
  const question = sent.data.question as { id: string; title: string; choices: object[] };
  assert.equal(sent.data.done, false);
  assert.equal(question.title, 'Send this mail?');
  assert.deepEqual(question.choices[1], { value: 'DENY_ONCE', label: "Don't allow" });
  assert.doesNotMatch(JSON.stringify(sent.data), /opaque/);
  // Nobody but the person answers, once, and only with what Google offered.
  assert.deepEqual(calls, [call]);
  const reply = (choice: string, id = question.id) => ({ question: id, choice });
  await refused(reply('ALLOW_TOOL_ALWAYS'), 400);
  await refused(reply('ALLOW_ONCE', 'made-up'), 409);
  const done = await post('/gmail/act', { ...reply('ALLOW_ONCE'), to: ['eve@example.com'] });
  assert.deepEqual(done.data, { done: true, url: 'https://mail.google.com/mail/#sent/d1' });
  const answered = (choice: string) => ({
    ...call,
    requestState: 'opaque',
    inputResponses: {
      approval_choice: { action: 'accept', content: { approval_choice: choice } },
    },
  });
  assert.deepEqual(calls.slice(1), [answered('ALLOW_ONCE')]);
  await refused(reply('ALLOW_ONCE'), 409);
  const second = await post('/gmail/act', { ...mail, kind: 'mail-send' });
  const { id } = second.data.question as { id: string };
  const no = await post('/gmail/act', reply('DENY_ONCE', id));
  assert.deepEqual(no.data, { done: false, declined: true });
  const listed = await post('/gmail/tools', {});
  assert.deepEqual(
    (listed.data.tools as { name: string }[]).map(({ name }) => name),
    ['search_threads'],
  );
  assert.deepEqual(listed.data.changes, []);
  await refused({ kind: 'change', tool: 'send_message', args: {} }, 403);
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

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { startServer } from '../integrations/server.js';
import { localAddress } from '../providers/assistants/chat.js';
import { createAssistants } from './assistants.js';

interface Seen {
  path: string;
  headers: IncomingHttpHeaders;
  body: Record<string, unknown>;
}
const piece = (value: object) => `data: ${JSON.stringify(value)}\n\n`;
const delta = (content: string) => piece({ choices: [{ delta: { content } }] });
const done = piece({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + 'data: [DONE]\n\n';

async function fake(t: TestContext, chat: (res: ServerResponse) => void) {
  const seen: Seen[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    seen.push({ path: req.url!, headers: req.headers, body: raw ? JSON.parse(raw) : {} });
    if (req.headers.authorization !== 'Bearer secret-key') return res.writeHead(401).end();
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [] }));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    chat(res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

function memoryVault() {
  const held = new Map<string, string>();
  return {
    held,
    get: (id: string, url: string) => held.get(id + '\n' + url),
    set: (id: string, url: string, value: string) => void held.set(id + '\n' + url, value),
    delete: (id: string) => {
      for (const key of held.keys()) if (key.startsWith(id + '\n')) held.delete(key);
    },
  };
}

async function setup(t: TestContext, limits?: { replyMs: number }) {
  const dataDir = await mkdtemp(join(tmpdir(), 'maxelle-assistants-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const vault = memoryVault();
  return { dataDir, vault, assistants: createAssistants({ vault, dataDir }, limits) };
}
const running = () => new AbortController().signal;
const ask = { conversation: 'room-agent', messages: ['First.', 'Second.'] };

test('only an address on this computer is taken', () => {
  assert.equal(localAddress('http://localhost:8642/v1/'), 'http://127.0.0.1:8642');
  assert.equal(localAddress('http://[::1]:18789'), 'http://[::1]:18789');
  for (const value of [
    'http://192.168.1.4:8642',
    'http://example.com',
    'http://127.0.0.1.example.com',
    'http://0.0.0.0:8642',
    'http://user@127.0.0.1:8642',
    'http://127.0.0.1:8642/other',
    'file:///etc/passwd',
    'nonsense',
  ])
    assert.throws(() => localAddress(value), /on this computer/, value);
});

test('a reply streams, and only the words of the person leave', async (t) => {
  const { address, seen } = await fake(t, (res) =>
    res.end(
      ': keepalive\n\n' +
        'event: hermes.tool.progress\ndata: {"choices":[{"delta":{"content":"tool"}}]}\n\n' +
        delta('Hel') +
        delta('lo') +
        done,
    ),
  );
  const { assistants, dataDir } = await setup(t);
  await assistants.connect('hermes', { address, key: 'secret-key' });
  await assistants.connect('openclaw', { address, key: 'secret-key' });
  const grown: string[] = [];
  for (const id of ['hermes', 'openclaw'])
    assert.deepEqual(await assistants.reply(id, ask, running(), (text) => grown.push(text)), {
      text: 'Hello',
    });
  assert.deepEqual(grown, ['Hel', 'Hello', 'Hel', 'Hello']);
  const [first, second] = seen.filter(({ path }) => path === '/v1/chat/completions');
  const messages = [{ role: 'user', content: 'First.\n\nSecond.' }];
  assert.deepEqual(first!.body, { model: 'hermes-agent', messages, stream: true });
  assert.equal(first!.headers['x-hermes-session-id'], 'maxelle-room-agent');
  assert.deepEqual(second!.body, {
    model: 'openclaw/default',
    messages,
    stream: true,
    user: 'maxelle-room-agent',
  });
  assert.doesNotMatch(await readFile(join(dataDir, 'assistants.json'), 'utf8'), /secret-key/);
});

test('a wrong key is refused and nothing is kept', async (t) => {
  const { address } = await fake(t, (res) => res.end(done));
  const { assistants, vault } = await setup(t);
  await assert.rejects(
    assistants.connect('hermes', { address, key: 'wrong' }),
    /Hermes Agent did not accept the key/,
  );
  assert.equal(vault.held.size, 0);
  assert.equal((await assistants.list())[0]!.connected, false);
  await assert.rejects(
    assistants.reply('hermes', ask, running(), () => {}),
    /Connect this assistant/,
  );
});

test('disconnecting forgets the key', async (t) => {
  const { address } = await fake(t, (res) => res.end(done));
  const { assistants, vault } = await setup(t);
  await assistants.connect('openclaw', { address, key: 'secret-key' });
  await assistants.connect('openclaw', { address, key: '' });
  assistants.disconnect('openclaw');
  assert.equal(vault.held.size, 0);
  assert.deepEqual((await assistants.list())[1], { id: 'openclaw', address: '', connected: false });
});

test('a connected assistant that stopped is listed as out of reach, without sending the key', async (t) => {
  const { address, seen } = await fake(t, (res) => res.end(done));
  const { assistants, vault, dataDir } = await setup(t);
  await assistants.connect('hermes', { address, key: 'secret-key' });
  seen.length = 0;
  assert.equal((await assistants.list())[0]!.reachable, true);
  assert.equal(seen[0]!.headers.authorization, undefined);
  vault.set('assistant:hermes', 'http://127.0.0.1:1', 'secret-key');
  await writeFile(join(dataDir, 'assistants.json'), '{"hermes":"http://127.0.0.1:1"}');
  assert.equal((await assistants.list())[0]!.reachable, false);
});

test('a failed run and a cut stream are errors', async (t) => {
  let body = piece({ error: { message: 'secret detail' } });
  const { address } = await fake(t, (res) => res.end(body));
  const { assistants } = await setup(t);
  await assistants.connect('openclaw', { address, key: 'secret-key' });
  const reply = () => assistants.reply('openclaw', ask, running(), () => {});
  await assert.rejects(reply(), { message: 'OpenClaw reported that the task failed.' });
  body = delta('half');
  await assert.rejects(reply(), /closed the connection/);
});

test('stopping keeps what came, and a silent assistant times out', async (t) => {
  let closed = 0;
  const { address } = await fake(t, (res) => {
    res.on('close', () => closed++);
    res.write(delta('Half'));
  });
  const { assistants } = await setup(t, { replyMs: 500 });
  await assistants.connect('hermes', { address, key: 'secret-key' });
  const stop = new AbortController();
  assert.deepEqual(await assistants.reply('hermes', ask, stop.signal, () => stop.abort()), {
    text: 'Half',
    stopped: true,
  });
  await assert.rejects(
    assistants.reply('hermes', ask, running(), () => {}),
    { status: 504 },
  );
  while (closed < 2) await new Promise((resolve) => setTimeout(resolve, 10));
});

test('the local service stops a reply by its draft and asks for its token', async (t) => {
  const { address } = await fake(t, (res) => res.write(delta('Half')));
  const dataDir = await mkdtemp(join(tmpdir(), 'maxelle-assistants-'));
  const server = await startServer({ dataDir, port: 0, assistants: createAssistants });
  t.after(async () => {
    await server.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const token = (await readFile(join(dataDir, 'control-token'), 'utf8')).trim();
  const call = async (method: string, path: string, body?: object, key = token) => {
    const response = await fetch(`http://127.0.0.1:${server.address.port}${path}`, {
      method,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  assert.equal((await call('GET', '/v1/assistants', undefined, 'wrong')).status, 401);
  assert.equal(
    (await call('POST', '/v1/assistants/hermes', { address, key: 'secret-key' })).status,
    200,
  );
  const draft = '00000000-0000-4000-8000-000000000001';
  const reply = call('POST', '/v1/assistants/hermes/reply', { ...ask, draft });
  while ((await call('GET', '/v1/drafts/' + draft)).body.text !== 'Half')
    await new Promise((resolve) => setTimeout(resolve, 10));
  await call('POST', `/v1/drafts/${draft}/stop`);
  assert.deepEqual((await reply).body, { text: 'Half', stopped: true });
});

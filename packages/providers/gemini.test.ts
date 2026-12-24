import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test, { type TestContext } from 'node:test';

import { geminiAdapter } from './api.js';
import { geminiBadKey, geminiDeclined, geminiModels, geminiUnfinished } from './models.js';
import { createRegistry, type ToolAccess } from './registry.js';

const key = 'AIza-test-secret-000000';
interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function google(t: TestContext, answer: (seen: Seen, reply: ServerResponse) => void) {
  const requests: Seen[] = [];
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const seen = {
        method: request.method!,
        url: request.url!,
        headers: request.headers,
        body: body ? JSON.parse(body) : undefined,
      };
      requests.push(seen);
      answer(seen, response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const registry = createRegistry([geminiAdapter(undefined, url)]);
  const turn = {
    provider: 'gemini',
    model: 'gemini-3.8-flash',
    messages: [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Hi' },
    ],
  };
  return { url, requests, registry, turn };
}

const json = (reply: ServerResponse, value: unknown, status = 200) =>
  reply.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
function sse(reply: ServerResponse, events: { event_type: string }[]) {
  reply.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const event of events)
    reply.write(`event: ${event.event_type}\ndata: ${JSON.stringify(event)}\n\n`);
  reply.end('event: done\ndata: [DONE]\n\n');
}
const interaction = (steps: unknown[], status = 'completed') => ({
  id: 'i',
  object: 'interaction',
  status,
  model: 'gemini-3.8-flash',
  steps,
});
const said = (text: string) => ({ type: 'model_output', content: [{ type: 'text', text }] });
const completed = (status = 'completed') => ({
  event_type: 'interaction.completed',
  interaction: { id: 'i', status },
});

test('streams the reply and the thinking, stores nothing', async (t) => {
  const { requests, registry, turn } = await google(t, (_, reply) =>
    sse(reply, [
      { event_type: 'interaction.created', interaction: { id: 'i', status: 'in_progress' } },
      { event_type: 'step.start', index: 0, step: { type: 'thought' } },
      {
        event_type: 'step.delta',
        index: 0,
        delta: { type: 'thought_summary', content: { type: 'text', text: 'Greeting.' } },
      },
      { event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: 's' } },
      { event_type: 'step.stop', index: 0 },
      { event_type: 'step.start', index: 1, step: { type: 'model_output' } },
      { event_type: 'step.delta', index: 1, delta: { type: 'text', text: 'Hel' } },
      { event_type: 'step.delta', index: 1, delta: { type: 'text', text: 'lo' } },
      { event_type: 'step.stop', index: 1 },
      completed(),
    ] as { event_type: string }[]),
  );
  const texts: string[] = [];
  const thoughts: string[] = [];
  const picture = { name: 'a.jpg', data: 'aGk=' };
  const result = await registry.reply(
    {
      ...turn,
      effort: 'minimal',
      messages: [
        ...turn.messages,
        { role: 'assistant', content: 'Yes?' },
        { role: 'user', content: 'Look', images: [picture] },
      ],
    },
    { apiKey: key, onText: (x) => texts.push(x), onThought: (x) => thoughts.push(x) },
  );
  assert.equal(result.text, 'Hello');
  assert.deepEqual(texts, ['Hel', 'Hello']);
  assert.deepEqual(thoughts, ['Greeting.']);
  const [{ url, headers, body }] = requests;
  assert.match(url, /^\/v1\/interactions/);
  assert.equal(headers['x-goog-api-key'], key);
  assert.ok(!url.includes(key));
  assert.equal(body.store, false);
  assert.equal(body.stream, true);
  assert.equal(body.system_instruction, 'Be brief.');
  assert.deepEqual(body.generation_config, {
    max_output_tokens: 16_384,
    thinking_level: 'low',
    thinking_summaries: 'auto',
  });
  assert.deepEqual(
    body.input.map((step: { type: string }) => step.type),
    ['user_input', 'model_output', 'user_input'],
  );
  assert.deepEqual(body.input[2].content[1], {
    type: 'image',
    mime_type: 'image/jpeg',
    data: 'aGk=',
  });
});

test('runs tools and sends every step back with its signature', async (t) => {
  const thought = {
    type: 'thought',
    signature: 'sig-1',
    summary: [{ type: 'text', text: 'Look' }],
  };
  const call = { type: 'function_call', id: 'c1', name: 'look', arguments: { at: 'x' } };
  const { requests, registry, turn } = await google(t, (_, reply) =>
    json(
      reply,
      requests.length === 1
        ? interaction([thought, call], 'requires_action')
        : interaction([said('Done.')]),
    ),
  );
  const called: unknown[] = [];
  const tools: ToolAccess = {
    url: '',
    token: '',
    list: [{ name: 'look', description: 'Looks', inputSchema: { type: 'object' } }],
    async call(name, args) {
      called.push([name, args]);
      return { text: 'A door', image: 'aGk=' };
    },
  };
  const thoughts: string[] = [];
  const result = await registry.reply(turn, {
    apiKey: key,
    tools,
    onThought: (x) => thoughts.push(x),
  });
  assert.equal(result.text, 'Done.');
  assert.deepEqual(called, [['look', { at: 'x' }]]);
  assert.equal(thoughts.at(-1), 'Look');
  const [first, second] = requests.map(({ body }) => body);
  assert.deepEqual(first.tools, [
    { type: 'function', name: 'look', description: 'Looks', parameters: { type: 'object' } },
  ]);
  assert.deepEqual(second.input.slice(1), [
    thought,
    call,
    {
      type: 'function_result',
      call_id: 'c1',
      name: 'look',
      result: [
        { type: 'text', text: 'A door' },
        { type: 'image', mime_type: 'image/jpeg', data: 'aGk=' },
      ],
    },
  ]);
  assert.equal(second.store, false);
});

test('says what went wrong without the key or Google’s words', async (t) => {
  let answer: (reply: ServerResponse) => void;
  const { requests, registry, turn } = await google(t, (_, reply) => answer(reply));
  const refusal = (status: number, code: unknown, message: string) => (reply: ServerResponse) =>
    void json(reply, { error: { code, message } }, status);
  const failure = async (context: object = {}) => {
    const error = await registry.reply(turn, { apiKey: key, ...context }).then(
      () => assert.fail('replied'),
      (reason: Error & { status?: number }) => reason,
    );
    assert.ok(!`${error.message} ${error.stack} ${JSON.stringify(error)}`.includes(key));
    return error;
  };
  for (const context of [{}, { onText: () => {} }]) {
    answer = refusal(400, 400, 'API key not valid: ' + key);
    assert.equal((await failure(context)).message, geminiBadKey);
    answer = refusal(401, 'authentication', 'Bad ' + key);
    assert.equal((await failure(context)).status, 401);
    answer = refusal(429, 'quota_exceeded', 'Quota of ' + key);
    assert.equal((await failure(context)).status, 429);
    answer = refusal(402, 'payment_required', 'Empty');
    assert.equal((await failure(context)).status, 429);
    answer = refusal(400, 'safety', 'Blocked');
    assert.equal((await failure(context)).message, geminiDeclined);
    answer = refusal(500, 'api_error', key);
    assert.equal((await failure(context)).status, 500);
  }
  // Nothing is tried twice, so one request per reply.
  assert.equal(requests.length, 12);
  const stream = { onText: () => {} };
  answer = (reply) =>
    sse(reply, [
      { event_type: 'error', error: { code: 'prohibited_content', message: key } },
    ] as never);
  assert.equal((await failure(stream)).message, geminiDeclined);
  answer = (reply) => sse(reply, [completed('failed')]);
  assert.equal((await failure(stream)).message, geminiUnfinished);
  answer = (reply) => sse(reply, []);
  assert.equal((await failure(stream)).message, geminiUnfinished);
  answer = (reply) => sse(reply, [completed()]);
  assert.equal((await failure(stream)).message, 'Provider returned no usable text.');
  answer = (reply) => void json(reply, interaction([]));
  assert.equal((await failure()).message, 'Provider returned no usable text.');
});

test('an overloaded Google is asked again before the person hears of it', async (t) => {
  let busy = 1;
  const { requests, registry, turn } = await google(t, (_, reply) =>
    busy-- > 0
      ? json(reply, { error: { code: 'service_unavailable', message: 'Busy' } }, 503)
      : json(reply, interaction([said('Hello')])),
  );
  assert.equal((await registry.reply(turn, { apiKey: key })).text, 'Hello');
  assert.equal(requests.length, 2);
  busy = 99;
  await assert.rejects(registry.reply(turn, { apiKey: key }), { status: 503 });
  assert.equal(requests.length, 5);
});

test('stops when asked', async (t) => {
  const stop = new AbortController();
  const { registry, turn } = await google(t, () => stop.abort());
  await assert.rejects(registry.reply(turn, { apiKey: key, signal: stop.signal }), {
    name: 'AbortError',
  });
});

test('lists the models that can hold a conversation', async (t) => {
  const model = (name: string, more: object = {}) => ({
    name: 'models/' + name,
    displayName: name.toUpperCase(),
    supportedGenerationMethods: ['generateContent'],
    thinking: true,
    ...more,
  });
  let status = 200;
  const { url, requests } = await google(t, (_, reply) =>
    status === 200
      ? void json(reply, {
          models: [
            model('gemini-3.8-flash'),
            model('gemini-3.6-flash'),
            model('gemini-3.8-flash-tts'),
            model('gemini-nano-banana-3'),
            model('gemma-4-31b-it'),
            model('gemini-embedding', { supportedGenerationMethods: ['embedContent'] }),
          ],
        })
      : void json(reply, { error: { code: 400, message: 'API key not valid ' + key } }, status),
  );
  const signal = AbortSignal.timeout(5000);
  const models = await geminiModels({ apiKey: key, signal }, url);
  assert.deepEqual(
    models.map(({ id, isDefault, efforts }) => [id, isDefault, efforts.join()]),
    [
      ['gemini-3.8-flash', true, 'low,medium,high'],
      ['gemini-3.6-flash', false, 'minimal,low,medium,high'],
    ],
  );
  assert.equal(requests[0].headers['x-goog-api-key'], key);
  assert.match(requests[0].url, /^\/v1\/models/);
  assert.ok(!requests[0].url.includes(key));
  status = 400;
  await assert.rejects(geminiModels({ apiKey: key, signal }, url), { message: geminiBadKey });
});

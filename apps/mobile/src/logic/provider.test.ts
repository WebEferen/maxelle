import test from 'node:test';
import assert from 'node:assert/strict';
import { streamReply, type Request } from './provider.js';

function stream(chunks: string[], status = 200) {
  const sent: { url: string; init: RequestInit }[] = [];
  return {
    sent,
    fetch: async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      return new Response(
        new ReadableStream({
          start(controller) {
            for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
            controller.close();
          },
        }),
        { status },
      );
    },
  };
}
const data = (value: unknown) => `data: ${JSON.stringify(value)}\r\n\r\n`;
const ask = (provider: Request['provider'], model = 'model'): Request => ({
  provider,
  model,
  key: 'secret-key',
  system: 'Be brief.',
  messages: [{ role: 'user', content: 'Hi' }],
});
const delta = (text: string) =>
  data({ type: 'content_block_delta', delta: { type: 'text_delta', text } });

test('an OpenAI reply grows as it arrives, across chunk borders', async () => {
  const whole =
    data({ choices: [{ delta: { content: 'Cześć' } }] }) +
    data({ choices: [{ delta: { content: ' Ola' } }] }) +
    'data: [DONE]\n\n';
  const server = stream([whole.slice(0, 17), whole.slice(17, 60), whole.slice(60)]);
  const seen: string[] = [];
  const text = await streamReply(ask('openai'), {
    fetch: server.fetch,
    onText: (value) => seen.push(value),
  });
  assert.equal(text, 'Cześć Ola');
  assert.deepEqual(seen, ['Cześć', 'Cześć Ola']);
  const body = JSON.parse(String(server.sent[0]!.init.body));
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.store, false);
});

test('an Anthropic reply is read, and the key goes only in its header', async () => {
  const server = stream([delta('Hello'), delta(' there'), data({ type: 'message_stop' })]);
  const text = await streamReply(ask('anthropic', 'claude-opus-5-6'), { fetch: server.fetch });
  assert.equal(text, 'Hello there');
  const { url, init } = server.sent[0]!;
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.equal((init.headers as Record<string, string>)['x-api-key'], 'secret-key');
  assert.doesNotMatch(String(init.body), /secret-key/);
  assert.equal(JSON.parse(String(init.body)).fallbacks, 'default');
});

test('a model without server fallback is asked without it', async () => {
  const server = stream([delta('Ok'), data({ type: 'message_stop' })]);
  await streamReply(ask('anthropic', 'claude-haiku-5-5'), { fetch: server.fetch });
  assert.equal(JSON.parse(String(server.sent[0]!.init.body)).fallbacks, undefined);
  assert.equal(
    (server.sent[0]!.init.headers as Record<string, string>)['anthropic-beta'],
    undefined,
  );
});

test('a reply that stops early or is declined is not kept', async () => {
  await assert.rejects(
    streamReply(ask('anthropic'), { fetch: stream([delta('Half')]).fetch }),
    /cut off/,
  );
  await assert.rejects(
    streamReply(ask('anthropic'), {
      fetch: stream([
        delta('No'),
        data({ type: 'message_delta', delta: { stop_reason: 'refusal' } }),
        data({ type: 'message_stop' }),
      ]).fetch,
    }),
    /declined/,
  );
});

test('errors are plain and never repeat what the service answered', async () => {
  await assert.rejects(
    streamReply(ask('openai'), { fetch: stream(['secret-key is wrong'], 401).fetch }),
    (error: Error) => /did not accept the key/.test(error.message) && !/secret/.test(error.message),
  );
  await assert.rejects(
    streamReply(ask('openai'), {
      fetch: async () => {
        throw new Error('secret-key');
      },
    }),
    /could not be reached/,
  );
});

const said = (text: string) =>
  data({ event_type: 'step.delta', index: 0, delta: { type: 'text', text } });
const completed = (status = 'completed') =>
  data({ event_type: 'interaction.completed', interaction: { status } });

test('a Gemini reply is read, nothing is stored there and the key goes only in its header', async () => {
  const server = stream([said('Hel'), said('lo'), completed(), 'data: [DONE]\n\n']);
  const request = ask('gemini');
  request.messages = [
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Look' },
        { type: 'image', mediaType: 'image/png', data: 'aGk=' },
        { type: 'pdf', name: 'a.pdf', data: 'cGRm' },
      ],
    },
    { role: 'assistant', content: 'Yes' },
  ];
  assert.equal(await streamReply(request, { fetch: server.fetch }), 'Hello');
  const { url, init } = server.sent[0]!;
  assert.equal(url, 'https://generativelanguage.googleapis.com/v1/interactions');
  assert.equal((init.headers as Record<string, string>)['x-goog-api-key'], 'secret-key');
  assert.doesNotMatch(String(init.body), /secret-key/);
  const body = JSON.parse(String(init.body));
  assert.equal(body.store, false);
  assert.equal(body.system_instruction, 'Be brief.');
  assert.deepEqual(body.input, [
    {
      type: 'user_input',
      content: [
        { type: 'text', text: 'Look' },
        { type: 'image', mime_type: 'image/png', data: 'aGk=' },
        { type: 'document', mime_type: 'application/pdf', data: 'cGRm' },
      ],
    },
    { type: 'model_output', content: [{ type: 'text', text: 'Yes' }] },
  ]);
});

test('what Gemini refuses is said plainly', async () => {
  const fails = (chunks: string[], message: RegExp, status = 200) =>
    assert.rejects(streamReply(ask('gemini'), { fetch: stream(chunks, status).fetch }), message);
  const error = (code: unknown, message: string) => [JSON.stringify({ error: { code, message } })];
  await fails(error(400, 'API key not valid: secret-key'), /did not accept the key/, 400);
  await fails(error('safety', 'Blocked'), /declined/, 400);
  await fails(error('payment_required', 'Empty'), /credit ran out/, 402);
  await fails([data({ event_type: 'error', error: { code: 'safety' } })], /declined/);
  await fails([said('Half'), 'data: [DONE]\n\n'], /cut off/);
  await fails([said('Half'), completed('failed')], /cut off/);
});

test('an overloaded provider is asked again, and Stop ends the waiting', async () => {
  let busy = 1;
  let sent = 0;
  const fetch = async (url: string, init: RequestInit) =>
    ++sent && busy-- > 0
      ? new Response('{}', { status: 503 })
      : stream([
          data({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } }),
          data({ type: 'message_stop' }),
        ]).fetch(url, init);
  assert.equal(await streamReply(ask('anthropic'), { fetch }), 'Hi');
  assert.equal(sent, 2);
  busy = 99;
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 20);
  await assert.rejects(streamReply(ask('anthropic'), { fetch, signal: stop.signal }), /Stopped/);
  assert.equal(sent, 3);
  await assert.rejects(streamReply(ask('anthropic'), { fetch }), /is busy right now/);
  assert.equal(sent, 6);
});

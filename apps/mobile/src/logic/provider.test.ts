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

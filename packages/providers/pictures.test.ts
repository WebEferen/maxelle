import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import type { Input, ThreadEvent, ThreadItem } from '@openai/codex-sdk';
import { claudeAdapter, codexAdapter, type ClaudeQuery } from './agents.js';
import { ollamaAdapter, openaiAdapter } from './api.js';
import { createRegistry } from './registry.js';

const data = Buffer.from('JPEG').toString('base64');
const messages = [
  { role: 'user', content: 'What is this?', images: [{ name: 'photo.png', data }] },
];
const reply = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

/** What the Codex SDK streams for finished items. */
function codexSays(...items: ThreadItem[]) {
  async function* events(): AsyncGenerator<ThreadEvent> {
    for (const item of items) yield { type: 'item.completed', item };
  }
  return { events: events() };
}

test('OpenAI and a local model with sight get the picture', async (t) => {
  const sent: Record<string, string> = {};
  let sees = true;
  t.mock.method(globalThis, 'fetch', (async (target, options) => {
    const request = new Request(target, options);
    const { pathname } = new URL(request.url);
    const body = await request.text();
    if (pathname === '/api/show')
      return reply({
        model_info: { architecture: 'llama' },
        capabilities: sees ? ['completion', 'vision'] : ['completion'],
      });
    sent[pathname] = body;
    return pathname === '/api/chat'
      ? reply({ message: { role: 'assistant', content: 'A cat' }, done: true })
      : reply({ choices: [{ message: { role: 'assistant', content: 'A cat' } }] });
  }) as typeof fetch);
  const registry = createRegistry([ollamaAdapter(), openaiAdapter()]);
  await registry.reply({ provider: 'openai', model: 'm', messages }, { apiKey: 'k' });
  assert.ok(sent['/v1/chat/completions'].includes('data:image/jpeg;base64,' + data));
  await registry.reply({ provider: 'ollama', model: 'm', messages });
  assert.deepEqual(JSON.parse(sent['/api/chat']).messages[0].images, [data]);

  sees = false;
  await assert.rejects(
    registry.reply({ provider: 'ollama', model: 'm', messages }),
    /cannot see pictures/,
  );
  // An older picture must not stop the rest of the conversation.
  const later = [...messages, { role: 'user', content: 'Thanks' }];
  await registry.reply({ provider: 'ollama', model: 'm', messages: later });
  assert.ok(!sent['/api/chat'].includes(data));
});

test('Claude gets the picture in the message, Codex as a file that is removed later', async (t) => {
  const before = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'fixture';
  t.after(() => {
    if (before === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = before;
  });
  const query: ClaudeQuery = async function* ({ prompt }) {
    assert.ok(typeof prompt !== 'string');
    const parts: unknown[] = [];
    for await (const { message } of prompt)
      if (Array.isArray(message.content)) parts.push(...message.content);
    assert.deepEqual(parts.slice(1), [
      { type: 'text', text: 'Picture from photo.png' },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } },
    ]);
    assert.ok(!JSON.stringify(parts[0]).includes(data));
    yield { type: 'result', subtype: 'success', is_error: false, result: 'A cat' };
  };
  let path = '';
  class FixtureCodex {
    startThread() {
      return {
        async runStreamed(prompt: Input) {
          assert.ok(typeof prompt !== 'string');
          const [text, picture] = prompt;
          assert.ok(text.type === 'text' && !text.text.includes(data));
          assert.ok(picture.type === 'local_image');
          path = picture.path;
          assert.equal(await readFile(path, 'utf8'), 'JPEG');
          return codexSays({ id: '1', type: 'agent_message', text: 'A cat' });
        },
      };
    }
  }
  const registry = createRegistry([
    claudeAdapter(async () => ({ query })),
    codexAdapter(async () => ({ Codex: FixtureCodex })),
  ]);
  await registry.reply({ provider: 'claude-sdk', model: 'm', messages });
  await registry.reply({ provider: 'codex-sdk', model: 'm', messages }, { apiKey: 'k' });
  await assert.rejects(readFile(path));
  await assert.rejects(
    registry.reply({
      provider: 'codex-sdk',
      model: 'm',
      messages: [{ role: 'user', content: 'x', images: [{ name: 'a' }] }],
    }),
    /Invalid message/,
  );
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { access } from 'node:fs/promises';
import type { ThreadEvent, ThreadItem, CodexOptions, ThreadOptions } from '@openai/codex-sdk';
import { createRegistry, type ModelAdapter, type ModelTurn } from './registry.js';
import { ollamaAdapter, openaiAdapter } from './api.js';
import {
  claudeAdapter,
  codexAdapter,
  limitError,
  type ClaudeQuery,
  type SignedInProfiles,
} from './agents.js';

const input: ModelTurn = {
  provider: 'custom',
  model: 'test',
  messages: [{ role: 'user', content: 'Plan a walking tour.' }],
};

/** What the Codex SDK streams for finished items. */
function codexSays(...items: ThreadItem[]) {
  async function* events(): AsyncGenerator<ThreadEvent> {
    for (const item of items) yield { type: 'item.completed', item };
  }
  return { events: events() };
}

test('independent adapters share a validated contract and host credentials stay out of the turn', async () => {
  const provider: ModelAdapter = {
    id: 'custom',
    async generate(turn, { apiKey, signal }) {
      assert.equal(apiKey, 'test-credential');
      assert.ok(signal instanceof AbortSignal);
      assert.deepEqual(turn, input);
      return 'Start with the waterfront.';
    },
  };
  const registry = createRegistry([provider]);
  assert.deepEqual(
    await registry.reply({ ...input, apiKey: 'discard-this' }, { apiKey: 'test-credential' }),
    { text: 'Start with the waterfront.' },
  );
  await assert.rejects(registry.reply({ ...input, provider: 'missing' }), /Unknown provider/);
  await assert.rejects(
    registry.reply({ ...input, messages: [{ role: 'tool', content: 'x' }] }),
    /Invalid message/,
  );
  assert.throws(() => createRegistry([provider, provider]), /duplicate/);
});

function response(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

test('Ollama confirms local weights before sending the transcript; OpenAI normalizes the reply', async (t) => {
  const calls: string[] = [];
  let remote = true;
  const transport: typeof fetch = async (target, options) => {
    const req = new Request(target, options);
    const url = new URL(req.url);
    calls.push(url.pathname);
    if (url.origin === 'http://127.0.0.1:11434') {
      if (url.pathname === '/api/show')
        return response(
          remote ? { remote_host: 'cloud.example' } : { model_info: { architecture: 'llama' } },
        );
      assert.equal(url.pathname, '/api/chat');
      assert.equal(remote, false, 'The conversation must never reach an unverified model.');
      return response({
        message: { role: 'assistant', content: 'Local answer' },
        done: true,
        prompt_eval_count: 30,
        eval_count: 5,
      });
    }
    assert.equal(url.href, 'https://api.openai.com/v1/chat/completions');
    assert.equal(req.headers.get('authorization'), 'Bearer fixture');
    const payload: unknown = await req.json();
    assert.ok(isRecord(payload));
    assert.equal(payload.store, false);
    assert.deepEqual(payload.messages, input.messages);
    return response({
      choices: [{ message: { role: 'assistant', content: 'API answer' } }],
      usage: { total_tokens: 12 },
    });
  };
  t.mock.method(globalThis, 'fetch', transport);
  const registry = createRegistry([ollamaAdapter(), openaiAdapter()]);
  await assert.rejects(registry.reply({ ...input, provider: 'ollama' }), /local model weights/);
  assert.deepEqual(calls, ['/api/show']);
  remote = false;
  let tokens = 0;
  const onUsage = (more: number) => (tokens += more);
  assert.deepEqual(await registry.reply({ ...input, provider: 'ollama' }, { onUsage }), {
    text: 'Local answer',
  });
  assert.equal(tokens, 35);
  assert.deepEqual(
    await registry.reply({ ...input, provider: 'openai' }, { apiKey: 'fixture', onUsage }),
    { text: 'API answer' },
  );
  assert.equal(tokens, 47);
  assert.deepEqual(calls, ['/api/show', '/api/show', '/api/chat', '/v1/chat/completions']);
});

test('agent SDK adapters isolate working directories and normalize final text', async () => {
  const workdirs: string[] = [];
  const previous = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'fixture';
  try {
    const query: ClaudeQuery = async function* ({ options }) {
      assert.ok(options?.cwd);
      workdirs.push(options.cwd);
      assert.deepEqual(options.tools, []);
      assert.deepEqual(options.settingSources, []);
      assert.equal(options.env?.ANTHROPIC_API_KEY, 'fixture');
      yield { type: 'result', subtype: 'success', is_error: false, result: 'Claude answer' };
    };
    class FixtureCodex {
      constructor(options: CodexOptions) {
        assert.equal(options.apiKey, 'fixture');
      }
      startThread(options: ThreadOptions) {
        assert.ok(options.workingDirectory);
        workdirs.push(options.workingDirectory);
        assert.equal(options.sandboxMode, 'read-only');
        return {
          async runStreamed(prompt: string) {
            const value: unknown = JSON.parse(prompt);
            assert.deepEqual(value, input.messages);
            return codexSays({ id: '1', type: 'agent_message', text: 'Codex answer' });
          },
        };
      }
    }
    const registry = createRegistry([
      claudeAdapter(async () => ({ query })),
      codexAdapter(async () => ({ Codex: FixtureCodex })),
    ]);
    assert.deepEqual(await registry.reply({ ...input, provider: 'claude-sdk' }), {
      text: 'Claude answer',
    });
    assert.deepEqual(
      await registry.reply({ ...input, provider: 'codex-sdk' }, { apiKey: 'fixture' }),
      {
        text: 'Codex answer',
      },
    );
    assert.equal(workdirs.length, 2);
    assert.notEqual(workdirs[0], workdirs[1]);
    for (const dir of workdirs) await assert.rejects(access(dir));
  } finally {
    if (previous === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previous;
  }
});

test('a signed-in account is used instead of a saved key', async () => {
  const previous = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'fixture';
  let turns = 0;
  const profiles: SignedInProfiles = {
    profile: async (provider) => '/profiles/' + provider,
    withCodex: async (run) => {
      turns++;
      return run('/profiles/codex-sdk');
    },
    environment: (extra) => ({ HOME: '/home/person', ...extra }),
    codexStore: 'keyring',
  };
  try {
    const query: ClaudeQuery = async function* ({ options }) {
      assert.equal(options?.env?.CLAUDE_CONFIG_DIR, '/profiles/claude-sdk');
      assert.ok(!('ANTHROPIC_API_KEY' in options.env));
      yield { type: 'result', subtype: 'success', is_error: false, result: 'Claude answer' };
    };
    class FixtureCodex {
      constructor({ apiKey, env, config }: CodexOptions) {
        assert.equal(apiKey, undefined);
        assert.equal(env?.CODEX_HOME, '/profiles/codex-sdk');
        assert.equal(config?.cli_auth_credentials_store, 'keyring');
      }
      startThread() {
        return {
          runStreamed: async () =>
            codexSays({ id: '1', type: 'agent_message', text: 'Codex answer' }),
        };
      }
    }
    const registry = createRegistry([
      claudeAdapter(async () => ({ query }), profiles),
      codexAdapter(async () => ({ Codex: FixtureCodex }), profiles),
    ]);
    assert.equal(
      (await registry.reply({ ...input, provider: 'claude-sdk' })).text,
      'Claude answer',
    );
    const codex = await registry.reply({ ...input, provider: 'codex-sdk' }, { apiKey: 'fixture' });
    assert.equal(codex.text, 'Codex answer');
    assert.equal(turns, 1);
  } finally {
    if (previous === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previous;
  }
});

test('a spent plan limit keeps its reset time and nothing else', () => {
  const error = limitError(
    'You’ve hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 26th, 2026 11:33 PM.',
  );
  assert.equal(
    error?.message,
    'The provider rate limit or billing limit was reached. It resets Dec 26th, 2026 11:33 PM.',
  );
  assert.equal(limitError('connection refused'), undefined);
});

test('a growing reply is reported by every provider that can', async (t) => {
  const encode = (parts: string[], type: string) =>
    new Response(parts.join(''), { headers: { 'content-type': type } });
  t.mock.method(globalThis, 'fetch', async (target: RequestInfo | URL, options?: RequestInit) => {
    const { pathname } = new URL(new Request(target, options).url);
    if (pathname === '/api/show') return response({ model_info: { architecture: 'llama' } });
    if (pathname === '/api/chat')
      return encode(
        ['One', ' two'].map(
          (content, index) =>
            JSON.stringify({ message: { role: 'assistant', content }, done: index === 1 }) + '\n',
        ),
        'application/x-ndjson',
      );
    return encode(
      [
        ...['One', ' two'].map(
          (content) => `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`,
        ),
        'data: [DONE]\n\n',
      ],
      'text/event-stream',
    );
  });
  const query: ClaudeQuery = async function* ({ options }) {
    assert.equal(options?.includePartialMessages, true);
    for (const text of ['One', ' two'])
      yield {
        type: 'stream_event',
        event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
      };
    yield { type: 'result', subtype: 'success', is_error: false, result: 'One two' };
  };
  const previous = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'fixture';
  try {
    const registry = createRegistry([
      ollamaAdapter(),
      openaiAdapter(),
      claudeAdapter(async () => ({ query })),
    ]);
    for (const provider of registry.ids()) {
      const seen: string[] = [];
      const reply = await registry.reply(
        { ...input, provider },
        { apiKey: 'fixture', onText: (text) => seen.push(text) },
      );
      assert.equal(reply.text, 'One two');
      assert.deepEqual(seen, ['One', 'One two']);
    }
  } finally {
    if (previous === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previous;
  }
});

test('search is switched on only when asked for, and each search is reported', async () => {
  const previous = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'fixture';
  const modes: unknown[] = [];
  const query: ClaudeQuery = async function* ({ options }) {
    modes.push(options?.tools);
    if (options?.maxTurns !== 1)
      yield {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 't',
              name: 'WebSearch',
              input: { query: 'ferry' },
              caller: { type: 'direct' },
            },
          ],
        },
      };
    yield { type: 'result', subtype: 'success', is_error: false, result: 'At nine.' };
  };
  class SearchingCodex {
    startThread(options: { webSearchMode?: string }) {
      modes.push(options.webSearchMode);
      return {
        runStreamed: async () =>
          codexSays(
            { id: 's', type: 'web_search', query: 'ferry' },
            { id: 'm', type: 'agent_message', text: 'At nine.' },
          ),
      };
    }
  }
  try {
    const registry = createRegistry([
      claudeAdapter(async () => ({ query })),
      codexAdapter(async () => ({ Codex: SearchingCodex })),
    ]);
    for (const provider of registry.ids()) {
      const searches: string[] = [];
      const context = { apiKey: 'fixture', onSearch: (text: string) => void searches.push(text) };
      await registry.reply({ ...input, provider }, context);
      assert.deepEqual(searches, ['ferry']);
      await registry.reply({ ...input, provider }, { apiKey: 'fixture' });
    }
    assert.deepEqual(modes, [['WebSearch', 'WebFetch'], [], 'live', 'disabled']);
  } finally {
    if (previous === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previous;
  }
});

test('reasoning is reported by the providers that show it, and the reply is not repeated in it', async (t) => {
  t.mock.method(globalThis, 'fetch', async (target: RequestInfo | URL, options?: RequestInit) => {
    const { pathname } = new URL(new Request(target, options).url);
    if (pathname === '/api/show') return response({ model_info: { architecture: 'llama' } });
    const parts = [{ thinking: 'Boats ' }, { thinking: 'first.' }, { content: 'At nine.' }];
    return new Response(
      parts
        .map((part, index) => {
          const message = { role: 'assistant', content: '', ...part };
          return JSON.stringify({ message, done: index === 2 }) + '\n';
        })
        .join(''),
      { headers: { 'content-type': 'application/x-ndjson' } },
    );
  });
  const previous = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'fixture';
  const query: ClaudeQuery = async function* ({ options }) {
    assert.deepEqual(options?.extraArgs, { 'thinking-display': 'summarized' });
    const delta = (thinking: string) =>
      ({
        type: 'stream_event',
        event: {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'thinking_delta', thinking, estimated_tokens: null },
        },
      }) as const;
    yield delta('Boats ');
    yield delta('first.');
    yield { type: 'result', subtype: 'success', is_error: false, result: 'At nine.' };
  };
  class ThinkingCodex {
    startThread() {
      return {
        runStreamed: async () =>
          codexSays(
            { id: 'r', type: 'reasoning', text: 'Boats first.' },
            { id: 'm', type: 'agent_message', text: 'At nine.' },
          ),
      };
    }
  }
  try {
    const registry = createRegistry([
      claudeAdapter(async () => ({ query })),
      codexAdapter(async () => ({ Codex: ThinkingCodex })),
      ollamaAdapter(),
    ]);
    for (const provider of registry.ids()) {
      let thought = '';
      const { text } = await registry.reply(
        { ...input, provider },
        { apiKey: 'fixture', onText: () => {}, onThought: (whole) => (thought = whole) },
      );
      assert.deepEqual([provider, text, thought], [provider, 'At nine.', 'Boats first.']);
    }
  } finally {
    if (previous === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previous;
  }
});

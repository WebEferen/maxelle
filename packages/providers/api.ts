import type OpenAI from 'openai';
import type { Ollama } from 'ollama';
import { reasons } from './models.js';
import type { ModelAdapter } from './registry.js';

const safeFetch: typeof fetch = (url, init) => fetch(url, { ...init, redirect: 'error' });

type OpenAILoader = () => Promise<{ default: typeof OpenAI }>;
type OllamaLoader = () => Promise<{ Ollama: typeof Ollama }>;

export function openaiAdapter(load: OpenAILoader = () => import('openai')): ModelAdapter {
  return {
    id: 'openai',
    async generate({ model, messages, effort }, { apiKey, signal }) {
      const key = apiKey ?? process.env.OPENAI_API_KEY;
      if (!key) throw new Error('Add an OpenAI API key in Settings.');
      const { default: OpenAI } = await load();
      const client = new OpenAI({
        apiKey: key,
        baseURL: 'https://api.openai.com/v1',
        fetch: safeFetch,
        maxRetries: 0,
      });
      const output = await client.chat.completions.create(
        {
          model,
          messages,
          store: false,
          // Thinking counts towards this limit and would otherwise leave no room for the reply.
          max_completion_tokens: reasons(model) ? 16_384 : 2048,
          ...(effort && reasons(model) ? { reasoning_effort: effort } : {}),
        },
        { signal },
      );
      const message = output.choices[0]?.message;
      return message?.content || message?.refusal || '';
    },
  };
}

export function ollamaAdapter(load: OllamaLoader = () => import('ollama')): ModelAdapter {
  return {
    id: 'ollama',
    async generate({ model, messages }, { signal }) {
      if (/[-:]cloud(?:$|:)/i.test(model))
        throw new Error('Choose a model downloaded to this computer.');
      const { Ollama } = await load();
      const localFetch: typeof fetch = (url, init) =>
        safeFetch(url, {
          ...init,
          signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
        });
      const local = new Ollama({ host: 'http://127.0.0.1:11434', fetch: localFetch });
      const metadata = await local.show({ model });
      // Recent daemons add remote markers to model aliases. These properties can
      // precede the corresponding type declarations in the JavaScript SDK.
      if (
        ('remote_model' in metadata && metadata.remote_model) ||
        ('remote_host' in metadata && metadata.remote_host) ||
        !Object.keys(metadata.model_info ?? {}).length
      ) {
        throw new Error('The local server did not confirm local model weights.');
      }
      const result = await local.chat({
        model,
        messages,
        stream: false,
        options: { num_predict: 2048 },
      });
      return result.message.content;
    },
  };
}

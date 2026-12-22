import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { efforts, type Effort } from './registry.js';

export interface ModelOption {
  id: string;
  name: string;
  description: string;
  isDefault: boolean;
  /** Levels this model accepts. Empty when it has no such setting. */
  efforts: Effort[];
}
type Lister = (context: { apiKey?: string; signal: AbortSignal }) => Promise<ModelOption[]>;

const safeFetch: typeof fetch = (url, init) => fetch(url, { ...init, redirect: 'error' });
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === 'string' ? value : '');

const known = (levels: readonly unknown[]) => efforts.filter((level) => levels.includes(level));
/** OpenAI's list does not say which models think, so this goes by name. */
export const reasons = (model: string) =>
  /^(?:o\d|gpt-(?:[5-9]|\d\d))/.test(model) && !/chat|^o1-(?:mini|preview)/.test(model);

export function decodeCodexModels(value: unknown): ModelOption[] {
  const data = isRecord(value) && Array.isArray(value.data) ? value.data : [];
  return data.filter(isRecord).flatMap((model) => {
    const id = text(model.model) || text(model.id);
    if (!id || model.hidden === true) return [];
    return [
      {
        id,
        name: text(model.displayName) || id,
        description: text(model.description),
        isDefault: model.isDefault === true,
        efforts: known(
          Array.isArray(model.supportedReasoningEfforts)
            ? model.supportedReasoningEfforts.map((level) =>
                isRecord(level) ? level.reasoningEffort : level,
              )
            : [],
        ),
      },
    ];
  });
}

/** The API lists every model of the account, including ones that cannot hold a conversation. */
export function chatModels(ids: readonly string[]): ModelOption[] {
  return ids
    .filter((id) => /^(?:gpt-|o\d|chatgpt-)/.test(id))
    .filter((id) => !/audio|image|realtime|transcribe|tts|search|instruct|embedding/.test(id))
    .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
    .map((id) => ({
      id,
      name: id,
      description: '',
      isDefault: false,
      efforts: reasons(id) ? known(['low', 'medium', 'high']) : [],
    }));
}

export const openaiModels: Lister = async ({ apiKey, signal }) => {
  const key = apiKey ?? process.env.OPENAI_API_KEY;
  if (!key) throw new Error('Add an OpenAI API key in Settings.');
  const { default: OpenAI } = await import('openai');
  const client = new OpenAI({
    apiKey: key,
    baseURL: 'https://api.openai.com/v1',
    fetch: safeFetch,
    maxRetries: 0,
  });
  const page = await client.models.list({ signal });
  return chatModels(page.data.map((model) => model.id));
};

export const ollamaModels: Lister = async ({ signal }) => {
  const { Ollama } = await import('ollama');
  const local = new Ollama({
    host: 'http://127.0.0.1:11434',
    fetch: (url, init) => safeFetch(url, { ...init, signal }),
  });
  const { models } = await local.list();
  return models
    .filter((model) => !('remote_host' in model && model.remote_host))
    .filter((model) => !/[-:]cloud(?:$|:)/i.test(model.name))
    .map((model) => ({
      id: model.name,
      name: model.name,
      description: model.details?.parameter_size ?? '',
      isDefault: false,
      efforts: [],
    }));
};

/** The SDK reports its models when a session starts. No message is sent and no account is needed. */
export const claudeModels: Lister = async ({ signal }) => {
  const { query } = await import('@anthropic-ai/claude-agent-sdk');
  const directory = await mkdtemp(join(tmpdir(), 'maxelle-models-'));
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener('abort', stop, { once: true });
  const session = query({
    prompt: (async function* () {
      await new Promise<void>((resolve) =>
        controller.signal.addEventListener('abort', () => resolve(), { once: true }),
      );
    })(),
    options: {
      cwd: directory,
      tools: [],
      settingSources: [],
      persistSession: false,
      abortController: controller,
      env: { PATH: process.env.PATH, HOME: directory, CLAUDE_CONFIG_DIR: directory },
    },
  });
  try {
    const models = await session.supportedModels();
    return models.map((model) => ({
      id: model.value,
      name: model.displayName,
      description: model.description,
      isDefault: model.value === 'default',
      efforts: model.supportsEffort ? known(model.supportedEffortLevels ?? []) : [],
    }));
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
    session.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(
      () => {},
    );
  }
};

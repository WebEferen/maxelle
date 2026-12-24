import type * as Genai from '@google/genai';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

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
/** An overloaded provider has done nothing yet, so the same request can go again. */
export const patientFetch: typeof fetch = async (url, init) => {
  for (const wait of [1000, 3000]) {
    // A request can be read once, so a copy goes first.
    const response = await safeFetch(url instanceof Request ? url.clone() : url, init);
    if (response.status !== 503 && response.status !== 529) return response;
    await response.body?.cancel();
    const signal = init?.signal ?? (url instanceof Request ? url.signal : undefined);
    await pause(wait, undefined, signal ? { signal } : {});
  }
  return safeFetch(url, init);
};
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

export const geminiApi = 'https://generativelanguage.googleapis.com';
export const geminiBadKey = 'Google did not accept the Gemini API key. Check it in Settings.';
export const geminiDeclined = 'Google declined to answer this.';
export const geminiUnfinished = 'Google did not finish this reply.';
const geminiBlocked =
  /^(?:safety|recitation|language|prohibited_content|spii|blocklist|content_blocked)$/;
const geminiStatuses: Record<string, number> = {
  authentication: 401,
  permission_denied: 403,
  failed_precondition: 403,
  payment_required: 429,
  rate_limit_exceeded: 429,
  quota_exceeded: 429,
  too_many_requests: 429,
};

/** Google's own words can repeat parts of the request, so only a status or our own text leaves. */
export function geminiFailure(failure: unknown): Error {
  const given = isRecord(failure) || failure instanceof Error ? (failure as object) : {};
  const { status: http, error, code: own, message } = given as Record<string, unknown>;
  const body = isRecord(error) && isRecord(error.error) ? error.error : error;
  const code = text(isRecord(body) ? body.code : own);
  if (geminiBlocked.test(code)) return new Error(geminiDeclined);
  if (http === 400 && /API.?key/i.test(text(message))) return new Error(geminiBadKey);
  const status = typeof http === 'number' ? (http === 402 ? 429 : http) : geminiStatuses[code];
  return Object.assign(new Error(geminiUnfinished), status ? { status } : {});
}

/** `vertexai` is named so that the environment cannot send the key anywhere else. */
export const geminiClient = ({ GoogleGenAI }: typeof Genai, apiKey: string, baseUrl: string) =>
  new GoogleGenAI({ apiKey, vertexai: false, httpOptions: { baseUrl, fetch: patientFetch } });

/** The other Gemini 3 and 4 models refuse the lowest level. */
export const thinksMinimally = (model: string) =>
  /^gemini-(?:helium|3\.6-flash|3\.5-flash-lite|3\.1-flash-lite|3-flash)/.test(model);

export const geminiModels = async (
  { apiKey, signal }: { apiKey?: string; signal: AbortSignal },
  baseUrl = geminiApi,
): Promise<ModelOption[]> => {
  const key = apiKey ?? process.env.GEMINI_API_KEY;
  if (!key) throw new Error('Add a Gemini API key in Settings.');
  const client = geminiClient(await import('@google/genai'), key, baseUrl);
  const models: ModelOption[] = [];
  try {
    const pages = await client.models.list({ config: { pageSize: 1000, abortSignal: signal } });
    for await (const model of pages) {
      const id = text(model.name).replace(/^models\//, '');
      // The list holds every model of the account, including ones that cannot hold a conversation.
      if (
        !id.startsWith('gemini-') ||
        !model.supportedActions?.includes('generateContent') ||
        /audio|image|live|tts|embedding|transcribe|robotics|omni|computer|nano/.test(id)
      )
        continue;
      models.push({
        id,
        name: model.displayName || id,
        description: '',
        isDefault: id === 'gemini-3.8-flash',
        efforts: model.thinking
          ? known([...(thinksMinimally(id) ? ['minimal'] : []), 'low', 'medium', 'high'])
          : [],
      });
    }
  } catch (error) {
    signal.throwIfAborted();
    throw geminiFailure(error);
  }
  return models.sort((a, b) => b.id.localeCompare(a.id, 'en', { numeric: true }));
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

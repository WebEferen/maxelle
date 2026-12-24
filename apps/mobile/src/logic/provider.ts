import { maxelleSays, type ChatPart, type ChatRequest } from '../../../../packages/sync/models.js';

/**
 * The phone talks to the model company itself. Neither vendor SDK supports React Native, so these
 * are the two streaming endpoints over fetch.
 */
export const providers = {
  openai: {
    label: 'OpenAI',
    defaultModel: 'gpt-4o-mini',
    keyHint: 'sk-…',
    url: 'https://api.openai.com/v1/chat/completions',
  },
  gemini: {
    label: 'Gemini',
    defaultModel: 'gemini-3.8-flash',
    keyHint: 'AIza…',
    url: 'https://generativelanguage.googleapis.com/v1/interactions',
  },
  anthropic: {
    label: 'Anthropic',
    defaultModel: 'claude-opus-5-6',
    keyHint: 'sk-ant-…',
    url: 'https://api.anthropic.com/v1/messages',
  },
} as const;
export type ProviderId = keyof typeof providers;
/** The models of the Maxelle plan. They need no key, so they are not one of the providers. */
export const planQuota = { id: 'maxelle', label: 'Plan quota', model: 'auto' } as const;
export const isProvider = (value: string): value is ProviderId => Object.hasOwn(providers, value);

export type Part =
  | { type: 'text'; text: string }
  | { type: 'image'; mediaType: string; data: string }
  | { type: 'pdf'; name: string; data: string };
export interface Turn {
  role: 'user' | 'assistant';
  content: string | Part[];
}
export interface Request {
  provider: ProviderId;
  model: string;
  key: string;
  system: string;
  messages: Turn[];
}
export interface Options {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  signal?: AbortSignal;
  /** The whole reply so far, each time it grows. */
  onText?: (text: string) => void;
}

const limit = 512_000;
/** Models that can hand a refused request to another model on the server. */
const withFallback = /^claude-(?:fable-5|opus-5|sonnet-5-[56])/;

/** Gemini takes a conversation as steps, and every part of a step names its kind. */
function step({ role, content }: Turn) {
  const parts = typeof content === 'string' ? [{ type: 'text' as const, text: content }] : content;
  return {
    type: role === 'assistant' ? 'model_output' : 'user_input',
    content: parts.map((part) => {
      if (part.type === 'text') return part;
      return {
        type: part.type === 'image' ? 'image' : 'document',
        mime_type: part.type === 'image' ? part.mediaType : 'application/pdf',
        data: part.data,
      };
    }),
  };
}

/** The shape each company takes a file in. */
function wire(provider: ProviderId, { role, content }: Turn) {
  if (typeof content === 'string') return { role, content };
  return {
    role,
    content: content.map((part) => {
      if (part.type === 'text') return part;
      const url = () =>
        `data:${part.type === 'image' ? part.mediaType : 'application/pdf'};base64,${part.data}`;
      if (provider === 'openai')
        return part.type === 'image'
          ? { type: 'image_url', image_url: { url: url() } }
          : { type: 'file', file: { filename: part.name, file_data: url() } };
      return part.type === 'image'
        ? { type: 'image', source: { type: 'base64', media_type: part.mediaType, data: part.data } }
        : {
            type: 'document',
            source: { type: 'base64', media_type: 'application/pdf', data: part.data },
            title: part.name,
          };
    }),
  };
}

function body({ provider, model, system, messages: turns }: Request) {
  if (provider === 'gemini')
    return {
      model,
      system_instruction: system,
      input: turns.map(step),
      // Without this Google keeps every conversation on its side.
      store: false,
      stream: true,
      generation_config: { max_output_tokens: 16_384 },
    };
  const messages = turns.map((turn) => wire(provider, turn));
  if (provider === 'openai')
    return {
      model,
      messages: [{ role: 'system', content: system }, ...messages],
      store: false,
      stream: true,
      max_completion_tokens: 16_384,
    };
  return {
    model,
    system,
    messages,
    stream: true,
    max_tokens: 32_000,
    ...(withFallback.test(model) ? { fallbacks: 'default' } : {}),
  };
}

function headers({ provider, key, model }: Request): Record<string, string> {
  if (provider === 'openai')
    return { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' };
  if (provider === 'gemini') return { 'x-goog-api-key': key, 'Content-Type': 'application/json' };
  return {
    'x-api-key': key,
    'anthropic-version': '2023-06-01',
    ...(withFallback.test(model) ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}),
    'Content-Type': 'application/json',
  };
}

/** Messages never carry what the provider answered, which can repeat parts of the request. */
function refused(status: number, label: string, files: boolean): string {
  if (files && (status === 400 || status === 413 || status === 415 || status === 422))
    return `${label} did not accept this request. The model may not take these files: try another model, or remove them.`;
  if (status === 401 || status === 403)
    return `${label} did not accept the key. Check it in Settings.`;
  if (status === 404) return `${label} does not know this model. Check its name in Settings.`;
  if (status === 429) return `${label} says there were too many requests, or the credit ran out.`;
  if (status === 503 || status === 529) return `${label} is busy right now. Try again in a moment.`;
  if (status >= 500) return `${label} has a problem right now. Try again soon.`;
  return `${label} did not accept this request.`;
}

type Event = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Why Google blocks an answer, as it names it. */
const blocked =
  /^(?:safety|recitation|language|prohibited_content|spii|blocklist|content_blocked)$/;

/** Gemini answers a bad key and a blocked request like any other bad request. */
async function geminiStatus(response: Response, label: string): Promise<number> {
  const said = (await response.json().catch(() => undefined)) as Event | undefined;
  const error = (Array.isArray(said) ? said[0] : said)?.error;
  if (blocked.test(error?.code)) throw new Error(`${label} declined to answer this.`);
  if (response.status === 402) return 429;
  return /API.?key/i.test(error?.message) ? 401 : response.status;
}

/** Splits a server-sent event stream into the JSON of its data lines, across chunk borders. */
export function eventReader(onData: (data: string) => void) {
  let rest = '';
  return (chunk: string) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines)
      if (line.startsWith('data:')) onData(line.slice(5).replace(/\r$/, '').trim());
  };
}

/** What the plan can read. The text goes along even when a file cannot. */
function planParts(content: Turn['content']): ChatPart[] {
  if (typeof content === 'string') return [{ text: content }];
  return content.map((part) =>
    part.type === 'text'
      ? { text: part.text }
      : part.type === 'image' && part.mediaType === 'image/jpeg'
        ? { image: part.data }
        : { text: '(A file that cannot be read on the phone. It can be on the computer.)' },
  );
}

/** A reply from the models of the plan, through the person's Maxelle account. */
export async function planReply(
  { model, system, messages }: Omit<Request, 'provider' | 'key'>,
  send: (body: ChatRequest, signal?: AbortSignal) => Promise<Response>,
  { signal, onText }: Omit<Options, 'fetch'>,
): Promise<string> {
  const known = new Set<unknown>(Object.values(maxelleSays));
  const said = (error: unknown) => new Error(known.has(error) ? String(error) : maxelleSays.failed);
  let response: Response;
  try {
    response = await send(
      {
        model,
        ...(system ? { system } : {}),
        thread: messages.map(({ role, content }) => ({
          role: role === 'assistant' ? 'model' : 'user',
          parts: planParts(content),
        })),
      },
      signal,
    );
  } catch {
    throw new Error(
      signal?.aborted ? 'Stopped.' : 'Maxelle could not be reached. Check your connection.',
    );
  }
  if (response.status === 401) throw new Error(maxelleSays.signIn);
  if (!response.ok || !response.body) {
    const answer = (await response.json().catch(() => undefined)) as
      | { error?: unknown }
      | undefined;
    throw said(answer?.error);
  }
  let text = '';
  let done = false;
  let trouble: unknown;
  const feed = eventReader((data) => {
    let event: { part?: ChatPart; end?: unknown; error?: unknown };
    try {
      event = JSON.parse(data) as typeof event;
    } catch {
      return;
    }
    if (event.error) trouble = event.error;
    if (event.end) done = true;
    if (!event.part?.text || event.part.thought) return;
    text += event.part.text;
    onText?.(text);
  });
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      feed(decoder.decode(next.value, { stream: true }));
    }
    feed(decoder.decode() + '\n');
  } catch {
    throw new Error(signal?.aborted ? 'Stopped.' : 'The reply was cut off. Try again.');
  } finally {
    reader.releaseLock();
  }
  if (trouble) throw said(trouble);
  if (!done) throw new Error('The reply was cut off. Try again.');
  if (!text.trim()) throw new Error(maxelleSays.failed);
  return text;
}

const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new Error('Stopped.'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
  });

export async function streamReply(request: Request, options: Options): Promise<string> {
  const { url, label } = providers[request.provider];
  const send = () =>
    options.fetch(url, {
      method: 'POST',
      headers: headers(request),
      body: JSON.stringify(body(request)),
      redirect: 'error',
      ...(options.signal ? { signal: options.signal } : {}),
    });
  let response: Response;
  try {
    response = await send();
    // An overloaded provider has done nothing yet, so the same request can go again.
    for (const wait of [1000, 3000]) {
      if (response.status !== 503 && response.status !== 529) break;
      await pause(wait, options.signal);
      response = await send();
    }
  } catch {
    throw new Error(
      options.signal?.aborted
        ? 'Stopped.'
        : `${label} could not be reached. Check your connection.`,
    );
  }
  if (!response.ok) {
    const files = request.messages.some(
      ({ content }) => typeof content !== 'string' && content.some(({ type }) => type !== 'text'),
    );
    const status =
      request.provider === 'gemini' ? await geminiStatus(response, label) : response.status;
    throw new Error(refused(status, label, files));
  }
  if (!response.body) throw new Error(`${label} sent no reply.`);

  let text = '';
  let done = false;
  let declined = false;
  let failed = false;
  const grow = (more: unknown) => {
    if (typeof more !== 'string' || !more) return;
    text += more;
    if (text.length > limit) failed = true;
    else options.onText?.(text);
  };
  const feed = eventReader((data) => {
    // Gemini sends this after a failure too.
    if (data === '[DONE]') return void (done ||= request.provider !== 'gemini');
    let event: Event;
    try {
      event = JSON.parse(data) as Event;
    } catch {
      return;
    }
    if (request.provider === 'openai') {
      const choice = event.choices?.[0];
      grow(choice?.delta?.content ?? choice?.delta?.refusal);
      if (event.error) failed = true;
    } else if (request.provider === 'gemini') {
      if (event.event_type === 'step.start' && event.step?.type === 'model_output')
        for (const part of event.step.content ?? []) grow(part.text);
      else if (event.event_type === 'step.delta' && event.delta?.type === 'text')
        grow(event.delta.text);
      else if (event.event_type === 'interaction.completed') {
        done = true;
        failed ||= !['completed', 'incomplete'].includes(event.interaction?.status);
      } else if (event.event_type === 'error') {
        declined = blocked.test(event.error?.code);
        failed = true;
      }
    } else if (event.type === 'content_block_delta' && event.delta?.type === 'text_delta')
      grow(event.delta.text);
    else if (event.type === 'message_delta') declined = event.delta?.stop_reason === 'refusal';
    else if (event.type === 'message_stop') done = true;
    else if (event.type === 'error') failed = true;
  });

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      feed(decoder.decode(next.value, { stream: true }));
      if (failed) break;
    }
    feed(decoder.decode() + '\n');
  } catch {
    throw new Error(options.signal?.aborted ? 'Stopped.' : 'The reply was cut off. Try again.');
  } finally {
    reader.releaseLock();
  }
  if (declined) throw new Error(`${label} declined to answer this.`);
  if (failed || !done) throw new Error('The reply was cut off. Try again.');
  if (!text.trim()) throw new Error(`${label} sent no reply.`);
  return text;
}

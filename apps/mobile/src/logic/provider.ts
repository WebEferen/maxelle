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
  anthropic: {
    label: 'Anthropic',
    defaultModel: 'claude-opus-5-6',
    keyHint: 'sk-ant-…',
    url: 'https://api.anthropic.com/v1/messages',
  },
} as const;
export type ProviderId = keyof typeof providers;
export const isProvider = (value: string): value is ProviderId => Object.hasOwn(providers, value);

export interface Turn {
  role: 'user' | 'assistant';
  content: string;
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

function body({ provider, model, system, messages }: Request) {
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
  return {
    'x-api-key': key,
    'anthropic-version': '2023-06-01',
    ...(withFallback.test(model) ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}),
    'Content-Type': 'application/json',
  };
}

/** Messages never carry what the provider answered, which can repeat parts of the request. */
function refused(status: number, label: string): string {
  if (status === 401 || status === 403)
    return `${label} did not accept the key. Check it in Settings.`;
  if (status === 404) return `${label} does not know this model. Check its name in Settings.`;
  if (status === 429) return `${label} says there were too many requests, or the credit ran out.`;
  if (status >= 500) return `${label} has a problem right now. Try again soon.`;
  return `${label} did not accept this request.`;
}

type Event = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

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

export async function streamReply(request: Request, options: Options): Promise<string> {
  const { url, label } = providers[request.provider];
  let response: Response;
  try {
    response = await options.fetch(url, {
      method: 'POST',
      headers: headers(request),
      body: JSON.stringify(body(request)),
      redirect: 'error',
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch {
    throw new Error(
      options.signal?.aborted
        ? 'Stopped.'
        : `${label} could not be reached. Check your connection.`,
    );
  }
  if (!response.ok) throw new Error(refused(response.status, label));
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
    if (data === '[DONE]') return void (done = true);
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

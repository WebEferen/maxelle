/**
 * Chat with models of a plan, through the AI Gateway on our own account. Contents pass through:
 * nothing of them is logged or stored, only providers that keep nothing may answer, and nothing
 * they say about a failure reaches the caller.
 */
import { dollar, monthlyModels, type Plan } from '../../../packages/sync/plan.ts';
import {
  maxelleSays as says,
  strengthOf,
  type ChatPart,
  type ChatRequest,
  type Strength,
} from '../../../packages/sync/models.ts';
import { ServiceError, type Sql } from '../../../packages/sync/service.ts';
import { grantMonth, reserve, settle, type Limits, type Refusal, type Spent } from './ledger.ts';
import { costOf, outputWithin, priceOf, type Tokens } from './prices.ts';

/** Who answers. The second one steps in when the first cannot, as the Gateway sees it. */
export const routes: Record<Strength, { model: string; instead: string; effort: string }> = {
  fast: { model: 'openai/gpt-6-luna', instead: 'anthropic/claude-haiku-5.5', effort: 'low' },
  strong: {
    model: 'openai/gpt-6.1-terra',
    instead: 'anthropic/claude-sonnet-5.6',
    effort: 'medium',
  },
};

export const bounds = {
  textBytes: 500_000,
  turns: 300,
  parts: 40,
  tools: 65,
  images: 8,
  imageChars: 1_500_000,
  imageSide: 4096,
  output: 16_384,
  leastOutput: 1024,
  /** Shorter than the route may run, so there is time left to settle. */
  answerMs: 240_000,
  holdMs: 360_000,
} as const;
/** The limit of one request at once, a minute and a day. The ceilings are in millionths. */
export function limitsFrom(env: NodeJS.ProcessEnv = process.env): Limits {
  const usd = (value: string | undefined, fallback: number) =>
    Math.round((value && Number(value) >= 0 ? Number(value) : fallback) * dollar);
  return {
    atOnce: 2,
    // Work in a folder takes a step a second.
    perMinute: 120,
    dayEach: usd(env.MODELS_DAILY_USD, 5),
    dayAll: usd(env.MODELS_DAILY_USD_ALL, 25),
  };
}

export interface ModelParts {
  /** What the Gateway knows us by. Without it there are no models. */
  key?: string | undefined;
  database<T>(work: (sql: Sql) => Promise<T>): Promise<T>;
  plan(user: string): Promise<Plan | undefined>;
  limits: Limits;
  request?: typeof fetch;
  /** Keeps the function alive until the settling is done, also when the caller has left. */
  keep?(work: Promise<unknown>): void;
  now?: () => number;
  answerMs?: number;
}

const invalid = () => new ServiceError(400, 'This request is not valid.');
const tooLarge = () => new ServiceError(413, says.tooLarge);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const toolName = /^[a-zA-Z0-9_.:-]{1,64}$/;

/** Width and height from the frame header of a JPEG. */
function jpegSize(data: string): [number, number] | undefined {
  const bytes = Buffer.from(data, 'base64');
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return undefined;
  for (let at = 2; at + 9 < bytes.length; ) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)];
    at += marker === 0xff ? 1 : 2 + bytes.readUInt16BE(at + 2);
  }
  return undefined;
}

interface Checked {
  request: ChatRequest & { model: Strength };
  /** No request can hold more input tokens than this. */
  inputBound: number;
  /** A fair guess, for when no use was reported. */
  inputGuess: number;
}

/** Rebuilds the request from the fields known here. Nothing else travels on. */
export function checkRequest(input: unknown): Checked {
  if (!isRecord(input)) throw invalid();
  const chosen = typeof input.model === 'string' ? strengthOf(input.model) : undefined;
  if (!chosen) throw invalid();
  let bytes = 0;
  let images = 0;
  let imageTokens = 0;
  let count = 0;
  const text = (value: unknown, empty = false): string => {
    if (typeof value !== 'string' || (!empty && !value)) throw invalid();
    bytes += Buffer.byteLength(value);
    if (bytes > bounds.textBytes) throw tooLarge();
    return value;
  };
  const named = (value: unknown) => {
    if (typeof value !== 'string' || !toolName.test(value)) throw invalid();
    return text(value);
  };
  const object = (value: unknown) => {
    if (!isRecord(value)) throw invalid();
    text(JSON.stringify(value));
    return value;
  };
  const image = (value: unknown): string => {
    if (typeof value !== 'string' || value.length > bounds.imageChars) throw tooLarge();
    if (++images > bounds.images) throw tooLarge();
    const size = /^[A-Za-z0-9+/]+={0,2}$/.test(value) ? jpegSize(value) : undefined;
    if (!size) throw invalid();
    if (size.some((side) => side > bounds.imageSide)) throw tooLarge();
    // Claude counts a token for 750 pixels up to a size it scales down to. This is above that.
    imageTokens += Math.min(6000, Math.max(1500, Math.ceil((size[0] * size[1]) / 500)));
    return value;
  };
  const id = (value: unknown) => (value === undefined ? {} : { id: text(value) });
  const part = (value: unknown, role: 'user' | 'model'): ChatPart => {
    if (!isRecord(value)) throw invalid();
    count++;
    const signature = value.signature === undefined ? {} : { signature: text(value.signature) };
    if (value.call !== undefined) {
      const call = value.call;
      if (role !== 'model' || !isRecord(call)) throw invalid();
      return {
        call: { ...id(call.id), name: named(call.name), args: object(call.args) },
        ...signature,
      };
    }
    if (value.result !== undefined) {
      const result = value.result;
      if (role !== 'user' || !isRecord(result)) throw invalid();
      return {
        result: {
          ...id(result.id),
          name: named(result.name),
          text: text(result.text, true),
          ...(result.failed === true ? { failed: true } : {}),
        },
      };
    }
    if (value.image !== undefined) {
      if (role !== 'user') throw invalid();
      return { image: image(value.image) };
    }
    return {
      text: text(value.text, true),
      ...(value.thought === true ? { thought: true } : {}),
      ...signature,
    };
  };
  const list = (value: unknown, most: number): unknown[] => {
    if (!Array.isArray(value) || !value.length) throw invalid();
    if (value.length > most) throw tooLarge();
    return value;
  };
  const thread = list(input.thread, bounds.turns).map((turn) => {
    if (!isRecord(turn) || (turn.role !== 'user' && turn.role !== 'model')) throw invalid();
    const role: 'user' | 'model' = turn.role;
    return { role, parts: list(turn.parts, bounds.parts).map((entry) => part(entry, role)) };
  });
  const tools =
    input.tools === undefined
      ? undefined
      : list(input.tools, bounds.tools).map((tool) => {
          if (!isRecord(tool)) throw invalid();
          return {
            name: named(tool.name),
            description: text(tool.description, true),
            inputSchema: object(tool.inputSchema),
          };
        });
  const system = input.system === undefined ? undefined : text(input.system);
  // A token is at least one byte. The rest is for what providers put around parts and tools.
  const inputBound = bytes + 16 * (count + (tools?.length ?? 0)) + 2048 + imageTokens;
  return {
    request: {
      // The app says which. An older one leaves it open.
      model: chosen === 'auto' ? 'fast' : chosen,
      thread,
      ...(system ? { system } : {}),
      ...(tools ? { tools } : {}),
    },
    inputBound,
    inputGuess: Math.ceil(bytes / 4) + imageTokens,
  };
}

/** A provider's mark goes back only to the model that made it. */
interface Mark {
  model: string;
  detail: unknown;
}
function markOf(value: string | undefined): Mark | undefined {
  try {
    const mark: unknown = JSON.parse(value ?? '');
    return isRecord(mark) && typeof mark.model === 'string' && isRecord(mark.detail)
      ? { model: mark.model, detail: mark.detail }
      : undefined;
  } catch {
    return undefined;
  }
}

/** The conversation as Chat Completions wants it: each result by itself, pictures from the person. */
function messagesOf({ thread, system }: ChatRequest, model: string): object[] {
  const messages: object[] = system ? [{ role: 'system', content: system }] : [];
  // Models that name no call are answered in the order they asked.
  let open: string[] = [];
  let made = 0;
  for (const { role, parts } of thread) {
    if (role === 'model') {
      open = [];
      const calls = parts.flatMap(({ call }) => {
        if (!call) return [];
        const id = call.id ?? 'call_' + ++made;
        open.push(id);
        return [
          {
            id,
            type: 'function',
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          },
        ];
      });
      const text = parts.map((part) => (part.thought ? '' : (part.text ?? ''))).join('');
      const details = parts.flatMap(({ signature }) => {
        const mark = markOf(signature);
        return mark?.model === model ? [mark.detail] : [];
      });
      if (!text && !calls.length) continue;
      messages.push({
        role: 'assistant',
        content: text || null,
        ...(calls.length ? { tool_calls: calls } : {}),
        ...(details.length ? { reasoning_details: details } : {}),
      });
      continue;
    }
    const content: object[] = [];
    for (const { text, image, result } of parts)
      if (result) {
        const id = result.id ?? open[0];
        open = open.filter((waiting) => waiting !== id);
        messages.push({
          role: 'tool',
          tool_call_id: id ?? '',
          content: result.failed ? 'Error: ' + result.text : result.text,
        });
      } else if (image)
        content.push({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + image } });
      else if (text) content.push({ type: 'text', text });
    if (content.length) messages.push({ role: 'user', content });
  }
  return messages;
}

const bodyOf = (request: Checked['request'], most: number): string => {
  const { model, instead, effort } = routes[request.model];
  return JSON.stringify({
    model,
    messages: messagesOf(request, model),
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: most,
    reasoning_effort: effort,
    ...(request.tools
      ? {
          tools: request.tools.map(({ name, description, inputSchema }) => ({
            type: 'function',
            function: { name, description, parameters: inputSchema },
          })),
        }
      : {}),
    providerOptions: {
      gateway: {
        models: [instead],
        caching: 'auto',
        zeroDataRetention: true,
        disallowPromptTraining: true,
      },
    },
  });
};

/** The JSON of each `data:` line of a server-sent stream. */
async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  const decoder = new TextDecoder();
  let held = '';
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    held += decoder.decode(chunk, { stream: true });
    const lines = held.split('\n');
    held = lines.pop()!;
    for (const line of lines)
      if (line.startsWith('data:') && line.slice(5).trim() !== '[DONE]') {
        const value: unknown = JSON.parse(line.slice(5));
        if (isRecord(value)) yield value;
      }
  }
}

const count = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.ceil(value) : 0;

interface Report extends Tokens {
  /** What the Gateway took for the request, in millionths of a dollar. */
  cost?: number;
}
function usageOf(value: unknown): Report | undefined {
  if (!isRecord(value) || !count(value.prompt_tokens)) return undefined;
  const cost = [value.gateway_cost, value.cost].find((usd) => typeof usd === 'number');
  return {
    input: count(value.prompt_tokens),
    cached: isRecord(value.prompt_tokens_details)
      ? count(value.prompt_tokens_details.cached_tokens)
      : 0,
    output: count(value.completion_tokens),
    // Seven digits, so 0.0000268 does not become one more millionth than it is.
    ...(cost ? { cost: Math.ceil(Number((cost * dollar).toFixed(4))) } : {}),
  };
}

interface Asked {
  id?: string;
  name: string;
  args: string;
}
/** Tool calls come in pieces. They are complete when the answer ends. */
function callOf({ id, name, args }: Asked): ChatPart | undefined {
  try {
    const parsed: unknown = JSON.parse(args || '{}');
    return isRecord(parsed) && name
      ? { call: { ...(id ? { id } : {}), name, args: parsed } }
      : undefined;
  } catch {
    return undefined;
  }
}

const refusals: Record<Refusal, [number, string]> = {
  balance: [402, says.credits],
  'at-once': [429, says.atOnce],
  rate: [429, says.rate],
  'day-each': [429, says.dayEach],
  'day-all': [503, says.dayAll],
};

export async function modelChat(
  parts: ModelParts,
  user: string,
  input: unknown,
  left: AbortSignal,
): Promise<Response> {
  const { key } = parts;
  if (!key) throw new ServiceError(503, says.unavailable);
  const plan = await parts.plan(user);
  if (!plan) throw new ServiceError(503, 'Your plan could not be checked. Try again.');
  if (!monthlyModels[plan]) throw new ServiceError(403, says.plan);
  const { request, inputBound, inputGuess } = checkRequest(input);
  const now = parts.now ?? Date.now;
  const { model } = routes[request.model];
  const price = priceOf(model, now());
  const reservation = await parts.database(async (sql) => {
    await grantMonth(sql, 'models', user, plan, now());
    return reserve(sql, {
      user,
      unit: 'models',
      model,
      most: costOf(price, { input: inputBound, output: bounds.output }),
      least: costOf(price, { input: inputBound, output: bounds.leastOutput }),
      ms: bounds.holdMs,
      now: now(),
      limits: parts.limits,
    });
  });
  if ('refused' in reservation) throw new ServiceError(...refusals[reservation.refused]);
  const { id, held } = reservation;
  // Told to the function before anything is sent, so a caller who leaves early is still charged.
  let settled!: () => void;
  parts.keep?.(new Promise<void>((resolve) => (settled = resolve)));
  const close = async (spent: Spent) => {
    try {
      return await parts.database((sql) => settle(sql, id, spent, now()));
    } finally {
      settled?.();
    }
  };

  const gone = new AbortController();
  const stop = () => gone.abort();
  if (left.aborted) stop();
  else left.addEventListener('abort', stop, { once: true });
  const late = AbortSignal.timeout(parts.answerMs ?? bounds.answerMs);
  let usage: Report | undefined;
  let written = 0;
  /** What was used is billed, whether or not the answer arrived. */
  const used = (): Spent => {
    const tokens = usage ?? { input: inputGuess, output: Math.ceil(written / 3) };
    const amount = usage?.cost ?? costOf(price, tokens);
    return {
      amount,
      // Without a report the ceilings count the whole reservation.
      cost: usage ? amount : held,
      inputTokens: tokens.input,
      outputTokens: tokens.output,
    };
  };

  let response: Response;
  let sent = false;
  try {
    if (gone.signal.aborted) throw new Error('left');
    sent = true;
    response = await (parts.request ?? fetch)('https://ai-gateway.vercel.sh/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: bodyOf(request, Math.min(bounds.output, outputWithin(price, held, inputBound))),
      redirect: 'error',
      signal: AbortSignal.any([gone.signal, late]),
    });
  } catch {
    // A request cut off on the way may still have been taken.
    await close(sent && (gone.signal.aborted || late.aborted) ? used() : { amount: 0, cost: 0 });
    throw new ServiceError(502, late.aborted ? says.slow : says.failed);
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    await close({ amount: 0, cost: 0 });
    console.error('Models: the provider answered ' + response.status);
    // 402: our balance at the Gateway or the budget of the project is used up.
    const [status, message] =
      response.status === 402
        ? [503, says.unavailable]
        : response.status === 429 || response.status === 503 || response.status === 529
          ? [429, says.busy]
          : [502, says.failed];
    throw new ServiceError(status as number, message as string);
  }

  const encoder = new TextEncoder();
  let out!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => void (out = controller),
    cancel: stop,
  });
  const send = (event: object) => {
    if (!gone.signal.aborted) out.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
  };
  const body = response.body;
  const pump = async () => {
    let problem: string | undefined = says.failed;
    try {
      const asked = new Map<number, Asked>();
      let served = model;
      for await (const chunk of events(body)) {
        usage = usageOf(chunk.usage) ?? usage;
        if (chunk.error) break;
        if (typeof chunk.model === 'string') served = chunk.model;
        const choice = Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
        if (!isRecord(choice)) continue;
        const delta = isRecord(choice.delta) ? choice.delta : {};
        if (typeof delta.reasoning === 'string' && delta.reasoning) {
          written += delta.reasoning.length;
          send({ part: { text: delta.reasoning, thought: true } });
        }
        for (const detail of Array.isArray(delta.reasoning_details) ? delta.reasoning_details : [])
          if (isRecord(detail) && (detail.signature || detail.data)) {
            const signature = JSON.stringify({ model: served, detail } satisfies Mark);
            send({ part: { text: '', thought: true, signature } });
          }
        if (typeof delta.content === 'string' && delta.content) {
          written += delta.content.length;
          send({ part: { text: delta.content } });
        }
        for (const piece of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
          if (!isRecord(piece)) continue;
          const at = typeof piece.index === 'number' ? piece.index : asked.size;
          const call = asked.get(at) ?? { name: '', args: '' };
          asked.set(at, call);
          const made = isRecord(piece.function) ? piece.function : {};
          if (typeof piece.id === 'string' && piece.id) call.id = piece.id;
          if (typeof made.name === 'string') call.name += made.name;
          if (typeof made.arguments === 'string') call.args += made.arguments;
          written += typeof made.arguments === 'string' ? made.arguments.length : 0;
        }
        const reason = choice.finish_reason;
        if (reason === 'content_filter') problem = says.declined;
        else if (reason === 'stop' || reason === 'length' || reason === 'tool_calls') {
          const calls = [...asked.values()].map(callOf);
          asked.clear();
          // Half a call must not run as if it were whole.
          if (calls.some((call) => !call)) continue;
          for (const call of calls) send({ part: call });
          problem = undefined;
        }
      }
    } catch {
      problem = late.aborted ? says.slow : says.failed;
    } finally {
      left.removeEventListener('abort', stop);
      let charged: number | undefined;
      try {
        charged = await close(used());
      } catch {
        console.error('Models: a request could not be settled');
      }
      send(problem ? { error: problem } : { end: { charged } });
      if (!gone.signal.aborted) out.close();
    }
  };
  void pump();
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/**
 * Chat with models on our own account. Contents pass through: nothing of them is logged or stored,
 * and nothing Google says about a failure reaches the caller.
 */
import { dollar, type Plan } from '../../../packages/sync/plan.ts';
import {
  maxelleModels,
  maxelleSays as says,
  type ChatPart,
  type ChatRequest,
} from '../../../packages/sync/models.ts';
import { ServiceError, type Sql } from '../../../packages/sync/service.ts';
import { reserve, settle, type Limits, type Refusal, type Spent } from './ledger.ts';
import { costOf, outputWithin, priceOf, type Tokens } from './prices.ts';

export const bounds = {
  textBytes: 500_000,
  turns: 300,
  parts: 40,
  tools: 64,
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
    perMinute: 30,
    dayEach: usd(env.MODELS_DAILY_USD, 5),
    dayAll: usd(env.MODELS_DAILY_USD_ALL, 25),
  };
}

export interface ModelParts {
  /** Our key. Without it there are no models. */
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
  request: ChatRequest;
  /** No request can hold more input tokens than this. */
  inputBound: number;
  /** A fair guess, for when Google reported nothing. */
  inputGuess: number;
}

/** Rebuilds the request from the fields known here. Nothing else travels on. */
export function checkRequest(input: unknown): Checked {
  if (!isRecord(input)) throw invalid();
  const model = maxelleModels.find(({ id }) => id === input.model);
  if (!model) throw invalid();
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
    // 258 tokens a tile of 768, and never less than Gemini 3 takes for one picture.
    imageTokens += Math.max(2240, 258 * size.reduce((n, side) => n * Math.ceil(side / 768), 1));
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
  const effort =
    input.effort === undefined
      ? undefined
      : (model.efforts as readonly unknown[]).includes(input.effort)
        ? String(input.effort)
        : 'low';
  // A token is at least one byte. The rest is for what Google puts around parts and tools.
  const inputBound = bytes + 16 * (count + (tools?.length ?? 0)) + 2048 + imageTokens;
  return {
    request: {
      model: model.id,
      thread,
      ...(effort ? { effort } : {}),
      ...(system ? { system } : {}),
      ...(tools ? { tools } : {}),
    },
    inputBound,
    inputGuess: Math.ceil(bytes / 4) + imageTokens,
  };
}

const geminiPart = ({ text, thought, image, call, result, signature }: ChatPart) => ({
  ...(call
    ? { functionCall: call }
    : result
      ? {
          functionResponse: {
            ...(result.id ? { id: result.id } : {}),
            name: result.name,
            response: result.failed ? { error: result.text } : { output: result.text },
          },
        }
      : image
        ? { inlineData: { mimeType: 'image/jpeg', data: image } }
        : { text, ...(thought ? { thought } : {}) }),
  ...(signature ? { thoughtSignature: signature } : {}),
});

const geminiBody = (
  { thread, system, tools, effort }: ChatRequest,
  maxOutputTokens: number,
): string =>
  JSON.stringify({
    contents: thread.map(({ role, parts }) => ({ role, parts: parts.map(geminiPart) })),
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    ...(tools
      ? {
          tools: [
            {
              functionDeclarations: tools.map(({ name, description, inputSchema }) => ({
                name,
                description,
                parametersJsonSchema: inputSchema,
              })),
            },
          ],
        }
      : {}),
    generationConfig: {
      maxOutputTokens,
      thinkingConfig: {
        includeThoughts: true,
        ...(effort ? { thinkingLevel: effort.toUpperCase() } : {}),
      },
    },
  });

/** The JSON of each `data:` line of a server-sent stream. */
async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  const decoder = new TextDecoder();
  let held = '';
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    held += decoder.decode(chunk, { stream: true });
    const lines = held.split('\n');
    held = lines.pop()!;
    for (const line of lines)
      if (line.startsWith('data:')) {
        const value: unknown = JSON.parse(line.slice(5));
        if (isRecord(value)) yield value;
      }
  }
}

const count = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.ceil(value) : 0;

function usageOf(value: unknown): Tokens | undefined {
  if (!isRecord(value) || !count(value.promptTokenCount)) return undefined;
  return {
    input: count(value.promptTokenCount) + count(value.toolUsePromptTokenCount),
    cached: count(value.cachedContentTokenCount),
    output: count(value.candidatesTokenCount) + count(value.thoughtsTokenCount),
  };
}

const declined = /^(?:SAFETY|RECITATION|LANGUAGE|PROHIBITED_CONTENT|SPII|BLOCKLIST|IMAGE_SAFETY)$/;

/** Ours of one part of Google's answer. */
function replyPart(value: unknown): ChatPart | undefined {
  if (!isRecord(value)) return undefined;
  const signature =
    typeof value.thoughtSignature === 'string' ? { signature: value.thoughtSignature } : {};
  const call = value.functionCall;
  if (isRecord(call) && typeof call.name === 'string')
    return {
      call: {
        ...(typeof call.id === 'string' ? { id: call.id } : {}),
        name: call.name,
        args: isRecord(call.args) ? call.args : {},
      },
      ...signature,
    };
  if (typeof value.text !== 'string')
    return signature.signature ? { text: '', ...signature } : undefined;
  return { text: value.text, ...(value.thought === true ? { thought: true } : {}), ...signature };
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
  if (plan !== 'ultimate') throw new ServiceError(403, says.plan);
  const { request, inputBound, inputGuess } = checkRequest(input);
  const now = parts.now ?? Date.now;
  const price = priceOf(request.model, now());
  const reservation = await parts.database((sql) =>
    reserve(sql, {
      user,
      unit: 'models',
      model: request.model,
      most: costOf(price, { input: inputBound, output: bounds.output }),
      least: costOf(price, { input: inputBound, output: bounds.leastOutput }),
      ms: bounds.holdMs,
      now: now(),
      limits: parts.limits,
    }),
  );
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
  let usage: Tokens | undefined;
  /** Google billed what it used, whether or not the answer arrived. */
  const used = (): Spent => {
    const tokens = usage ?? { input: inputGuess, output: 0 };
    const amount = costOf(price, tokens);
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
    response = await (parts.request ?? fetch)(
      `https://generativelanguage.googleapis.com/v1beta/models/${request.model}:streamGenerateContent?alt=sse`,
      {
        method: 'POST',
        headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
        body: geminiBody(request, Math.min(bounds.output, outputWithin(price, held, inputBound))),
        redirect: 'error',
        signal: AbortSignal.any([gone.signal, late]),
      },
    );
  } catch {
    // A request cut off on the way may still have been taken by Google.
    await close(sent && (gone.signal.aborted || late.aborted) ? used() : { amount: 0, cost: 0 });
    throw new ServiceError(502, late.aborted ? says.slow : says.failed);
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    await close({ amount: 0, cost: 0 });
    console.error('Models: the provider answered ' + response.status);
    throw new ServiceError(
      response.status === 429 ? 429 : 502,
      response.status === 429 ? says.busy : says.failed,
    );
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
      for await (const chunk of events(body)) {
        usage = usageOf(chunk.usageMetadata) ?? usage;
        if (chunk.error) break;
        if (isRecord(chunk.promptFeedback) && chunk.promptFeedback.blockReason)
          problem = says.declined;
        const candidate = Array.isArray(chunk.candidates) ? chunk.candidates[0] : undefined;
        if (!isRecord(candidate)) continue;
        const content = isRecord(candidate.content) ? candidate.content.parts : undefined;
        for (const entry of Array.isArray(content) ? content : []) {
          const part = replyPart(entry);
          if (part) send({ part });
        }
        const reason = candidate.finishReason;
        if (reason === 'STOP' || reason === 'MAX_TOKENS') problem = undefined;
        else if (typeof reason === 'string' && declined.test(reason)) problem = says.declined;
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

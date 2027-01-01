import type * as Genai from '@google/genai';
import type { GoogleGenAI, Interactions } from '@google/genai';
import type OpenAI from 'openai';
import type { Message, Ollama } from 'ollama';
import {
  geminiApi,
  geminiClient,
  geminiFailure,
  geminiUnfinished,
  patientFetch,
  reasons,
  thinksMinimally,
} from './models.js';
import {
  picturesIn,
  thinkingAloud,
  withoutPictures,
  type ModelAdapter,
  type ModelContext,
  type ModelMessage,
  type ModelTurn,
  type ToolAccess,
} from './registry.js';

const safeFetch: typeof fetch = (url, init) => fetch(url, { ...init, redirect: 'error' });

type OpenAILoader = () => Promise<{ default: typeof OpenAI }>;
type OllamaLoader = () => Promise<{ Ollama: typeof Ollama }>;

const maxToolRounds = 80;
const keptViews = 3;
const omitted = '(An older view, left out.)';
/** Every call returns the whole screen again, so old ones only cost time and money. */
export function dropOldViews(messages: { role: string; content?: unknown }[]): void {
  const views = messages.filter(
    (message) =>
      message.content !== omitted &&
      (message.role === 'tool' ||
        (Array.isArray(message.content) &&
          message.content.some((part) => part.type === 'image_url'))),
  );
  const size = views.reduce((sum, { content }) => sum + JSON.stringify(content).length, 0);
  // Dropping in batches keeps the start of the conversation the same, so providers can cache it.
  if (size > 90_000) for (const view of views.slice(0, -keptViews)) view.content = omitted;
}
function decodeArguments(text: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text || '{}');
    if (typeof value === 'object' && value !== null && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {
    /* Reported to the model by the tool. */
  }
  return {};
}

const jpeg = 'data:image/jpeg;base64,';
const seen = ({ role, content, images }: ModelMessage): OpenAI.Chat.ChatCompletionMessageParam =>
  images && role === 'user'
    ? {
        role,
        content: [
          { type: 'text', text: content },
          ...images.map(({ data }) => ({
            type: 'image_url' as const,
            image_url: { url: jpeg + data },
          })),
        ],
      }
    : { role, content };
const seenInput = ({ role, content, images }: ModelMessage): OpenAI.Responses.EasyInputMessage =>
  images && role === 'user'
    ? {
        role,
        content: [
          { type: 'input_text', text: content },
          ...images.map(({ data }) => ({
            type: 'input_image' as const,
            image_url: jpeg + data,
            detail: 'auto' as const,
          })),
        ],
      }
    : { role, content };

async function searched(
  client: OpenAI,
  { model, messages, effort }: Pick<ModelTurn, 'model' | 'messages' | 'effort'>,
  { signal, onText, onSearch }: Pick<ModelContext, 'signal' | 'onText' | 'onSearch'>,
): Promise<string> {
  const events = await client.responses.create(
    {
      model,
      input: messages.map(seenInput),
      store: false,
      stream: true,
      max_output_tokens: 16_384,
      tools: [{ type: 'web_search' }],
      // Search does not work with the lowest level.
      ...(effort && reasons(model)
        ? { reasoning: { effort: effort === 'minimal' ? 'low' : effort } }
        : {}),
    },
    { signal },
  );
  let text = '';
  for await (const event of events) {
    if (event.type === 'response.output_text.delta') {
      text += event.delta;
      onText?.(text);
    } else if (
      event.type === 'response.output_item.done' &&
      event.item.type === 'web_search_call'
    ) {
      // The typings of this SDK version leave the query out.
      const { action } = event.item as { action?: { query?: string } };
      onSearch?.(action?.query || 'web');
    } else if (event.type === 'response.failed' || event.type === 'error')
      throw new Error('OpenAI did not finish this turn.');
  }
  return text;
}

type More = Partial<OpenAI.Chat.ChatCompletionCreateParamsNonStreaming>;
/** Some servers send the reasoning beside the words. The typings of the SDK do not know it. */
const reasoningIn = (part: object | null | undefined): string => {
  const { reasoning_content: long, reasoning: short } = (part ?? {}) as Record<string, unknown>;
  return typeof long === 'string' ? long : typeof short === 'string' ? short : '';
};

/** Lets the model call tools until it answers. */
export async function withTools(
  client: OpenAI,
  model: string,
  messages: readonly ModelMessage[],
  more: More,
  tools: ToolAccess,
  {
    signal,
    onThought,
    onUsage,
  }: {
    signal: AbortSignal;
    onThought: ModelContext['onThought'] | undefined;
    onUsage?: ModelContext['onUsage'] | undefined;
  },
): Promise<string> {
  const thoughts = thinkingAloud(onThought);
  const thread: OpenAI.Chat.ChatCompletionMessageParam[] = messages.map(seen);
  for (let round = 0; round < maxToolRounds; round++) {
    const { choices, usage } = await client.chat.completions.create(
      {
        ...more,
        model,
        messages: thread,
        tools: tools.list.map(({ name, description, inputSchema }) => ({
          type: 'function' as const,
          function: { name, description, parameters: inputSchema },
        })),
      },
      { signal },
    );
    if (usage) onUsage?.(usage.total_tokens);
    const message = choices[0]?.message;
    const calls = message?.tool_calls ?? [];
    if (!message || !calls.length) return message?.content || message?.refusal || '';
    thoughts.add(reasoningIn(message));
    thoughts.add(message.content ?? '');
    thread.push(message);
    const images: string[] = [];
    for (const call of calls) {
      const made = call.type === 'function' ? call.function : undefined;
      const result = await tools.call(made?.name ?? '', decodeArguments(made?.arguments ?? ''));
      thread.push({ role: 'tool', tool_call_id: call.id, content: result.text });
      if (result.image) images.push(result.image);
    }
    for (const image of images)
      thread.push({
        role: 'user',
        content: [{ type: 'image_url', image_url: { url: jpeg + image } }],
      });
    dropOldViews(thread);
  }
  throw new Error('The task took too many steps.');
}

/** One reply without tools, reported as it grows when somebody listens. */
export async function spoken(
  client: OpenAI,
  model: string,
  messages: readonly ModelMessage[],
  more: More,
  {
    signal,
    onText,
    onThought,
    onUsage,
  }: {
    signal: AbortSignal;
    onText: ModelContext['onText'] | undefined;
    onThought?: ModelContext['onThought'] | undefined;
    onUsage?: ModelContext['onUsage'] | undefined;
  },
): Promise<string> {
  const request = { ...more, model, messages: messages.map(seen) };
  if (!onText) {
    const output = await client.chat.completions.create({ ...request, stream: false }, { signal });
    if (output.usage) onUsage?.(output.usage.total_tokens);
    const message = output.choices[0]?.message;
    return message?.content || message?.refusal || '';
  }
  let text = '';
  const thoughts = thinkingAloud(onThought);
  const parts = await client.chat.completions.create({ ...request, stream: true }, { signal });
  for await (const { choices } of parts) {
    const delta = choices[0]?.delta;
    thoughts.grow(reasoningIn(delta));
    const grown = delta?.content || delta?.refusal;
    if (grown) onText((text += grown));
  }
  return text;
}

export function openaiAdapter(load: OpenAILoader = () => import('openai')): ModelAdapter {
  return {
    id: 'openai',
    async generate(
      { model, messages, effort },
      { apiKey, signal, tools, onText, onSearch, onThought, onUsage },
    ) {
      const key = apiKey ?? process.env.OPENAI_API_KEY;
      if (!key) throw new Error('Add an OpenAI API key in Settings.');
      const { default: OpenAI } = await load();
      const client = new OpenAI({
        apiKey: key,
        baseURL: 'https://api.openai.com/v1',
        fetch: patientFetch,
        maxRetries: 0,
      });
      const more = {
        store: false,
        // Thinking counts towards this limit and would otherwise leave no room for the reply.
        max_completion_tokens: reasons(model) ? 16_384 : 4096,
        ...(effort && reasons(model) ? { reasoning_effort: effort } : {}),
      };
      if (tools)
        return withTools(client, model, messages, { ...more, parallel_tool_calls: false }, tools, {
          signal,
          onThought,
          onUsage,
        });
      if (onSearch) {
        try {
          return await searched(client, { model, messages, effort }, { signal, onText, onSearch });
        } catch (error) {
          // Older models know no search. They still answer from what they know.
          if (!(error instanceof OpenAI.BadRequestError)) throw error;
        }
      }
      return spoken(client, model, messages, more, { signal, onText, onUsage });
    },
  };
}

type GeminiLoader = () => Promise<typeof Genai>;

const geminiSteps = (messages: readonly ModelMessage[]): Interactions.Step[] =>
  messages.map(({ role, content, images }) =>
    role === 'assistant'
      ? { type: 'model_output', content: [{ type: 'text', text: content }] }
      : {
          type: 'user_input',
          content: [
            { type: 'text', text: content },
            ...(images ?? []).map(({ data }) => ({
              type: 'image' as const,
              mime_type: 'image/jpeg' as const,
              data,
            })),
          ],
        },
  );
const textsOf = (parts: Interactions.ModelOutputStep['content']): string =>
  (parts ?? []).map((part) => (part.type === 'text' ? part.text : '')).join('');
const saidIn = (steps: readonly Interactions.Step[]): string =>
  steps.map((step) => (step.type === 'model_output' ? textsOf(step.content) : '')).join('');

export function geminiAdapter(
  load: GeminiLoader = () => import('@google/genai'),
  baseUrl = geminiApi,
): ModelAdapter {
  return {
    id: 'gemini',
    async generate(
      { model, messages, effort },
      { apiKey, signal, tools, onText, onThought, onUsage },
    ) {
      const key = apiKey ?? process.env.GEMINI_API_KEY;
      if (!key) throw new Error('Add a Gemini API key in Settings.');
      const client: GoogleGenAI = geminiClient(await load(), key, baseUrl);
      const system = messages.flatMap((m) => (m.role === 'system' ? [m.content] : []));
      const thread = geminiSteps(messages.filter((m) => m.role !== 'system'));
      const request = {
        model,
        // Without this Google keeps every conversation on its side.
        store: false,
        ...(system.length ? { system_instruction: system.join('\n\n') } : {}),
        generation_config: {
          max_output_tokens: 16_384,
          ...(effort
            ? {
                thinking_level: effort === 'minimal' && !thinksMinimally(model) ? 'low' : effort,
              }
            : {}),
          ...(onThought ? { thinking_summaries: 'auto' as const } : {}),
        },
      };
      const options = { retries: { strategy: 'none' as const }, fetch_options: { signal } };
      const failed = (error: unknown) => {
        signal.throwIfAborted();
        return geminiFailure(error);
      };
      const thoughts = thinkingAloud(onThought);
      const once = async (functions?: Interactions.Function[]) => {
        let reply;
        try {
          reply = await client.interactions.create(
            { ...request, input: thread, ...(functions ? { tools: functions } : {}) },
            options,
          );
        } catch (error) {
          throw failed(error);
        }
        if (reply.usage?.total_tokens) onUsage?.(reply.usage.total_tokens);
        const steps = reply.steps ?? [];
        for (const step of steps)
          if (step.type === 'thought') thoughts.add(textsOf(step.summary));
          else if (step.type === 'model_output' && step.error) throw geminiFailure(step.error);
        if (reply.status === 'failed') throw new Error(geminiUnfinished);
        return steps;
      };
      if (tools) {
        const functions = tools.list.map(({ name, description, inputSchema }) => ({
          type: 'function' as const,
          name,
          description,
          parameters: inputSchema,
        }));
        for (let round = 0; round < maxToolRounds; round++) {
          const steps = await once(functions);
          const calls = steps.filter((step) => step.type === 'function_call');
          if (!calls.length) return saidIn(steps);
          thoughts.add(saidIn(steps));
          // Thought signatures sit in these steps, and Google refuses a history without them.
          thread.push(...steps);
          for (const call of calls) {
            const result = await tools.call(call.name, call.arguments);
            thread.push({
              type: 'function_result',
              call_id: call.id,
              name: call.name,
              ...(result.failed ? { is_error: true } : {}),
              result: [
                { type: 'text', text: result.text },
                ...(result.image
                  ? [{ type: 'image' as const, mime_type: 'image/jpeg', data: result.image }]
                  : []),
              ],
            });
          }
          dropOldViews(
            thread
              .filter((step) => step.type === 'function_result')
              .map((step) => ({
                role: 'tool',
                get content() {
                  return step.result;
                },
                set content(value) {
                  step.result = value as string;
                },
              })),
          );
        }
        throw new Error('The task took too many steps.');
      }
      if (!onText && !onThought) return saidIn(await once());
      let text = '';
      let finished = false;
      const grow = (more: string) => {
        if (!more) return;
        text += more;
        onText?.(text);
      };
      try {
        const events = await client.interactions.create(
          { ...request, input: thread, stream: true },
          options,
        );
        for await (const event of events) {
          if (event.event_type === 'step.start') {
            if (event.step.type === 'model_output') grow(textsOf(event.step.content));
            else if (event.step.type === 'thought') {
              thoughts.part();
              thoughts.grow(textsOf(event.step.summary));
            }
          } else if (event.event_type === 'step.delta') {
            if (event.delta.type === 'text') grow(event.delta.text);
            else if (event.delta.type === 'thought_summary' && event.delta.content?.type === 'text')
              thoughts.grow(event.delta.content.text);
          } else if (event.event_type === 'error') throw event.error;
          else if (event.event_type === 'interaction.completed')
            finished = ['completed', 'incomplete'].includes(event.interaction.status);
        }
      } catch (error) {
        throw failed(error);
      }
      if (!finished) throw new Error(geminiUnfinished);
      return text;
    },
  };
}

export function ollamaAdapter(load: OllamaLoader = () => import('ollama')): ModelAdapter {
  return {
    id: 'ollama',
    async generate({ model, messages: given }, { signal, tools, onText, onThought, onUsage }) {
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
      const sighted = !picturesIn(given).length || metadata.capabilities?.includes('vision');
      const messages: Message[] = (sighted ? given : withoutPictures(given)).map(
        ({ role, content, images }) => ({
          role,
          content,
          ...(images ? { images: images.map(({ data }) => data) } : {}),
        }),
      );
      // Ollama silently drops the start of a conversation that does not fit its small default.
      const size = messages.reduce((sum, { content }) => sum + Buffer.byteLength(content), 0);
      const options = {
        num_predict: 4096,
        ...(size > 9000
          ? { num_ctx: Math.min(32_768, 8192 * Math.ceil((size / 3 + 4096) / 8192)) }
          : {}),
      };
      const counted = (said: { prompt_eval_count?: number; eval_count?: number }) =>
        onUsage?.((said.prompt_eval_count ?? 0) + (said.eval_count ?? 0));
      const thoughts = thinkingAloud(onThought);
      if (tools) {
        const thread: Message[] = [...messages];
        for (let round = 0; round < maxToolRounds; round++) {
          const answer = await local.chat({
            model,
            messages: thread,
            stream: false,
            options: { num_predict: 2048, num_ctx: 32_768 },
            tools: tools.list.map(({ name, description, inputSchema }) => ({
              type: 'function',
              function: { name, description, parameters: inputSchema },
            })),
          });
          const { message } = answer;
          counted(answer);
          thoughts.add(message.thinking ?? '');
          if (!message.tool_calls?.length) return message.content;
          thoughts.add(message.content);
          thread.push(message);
          for (const { function: made } of message.tool_calls) {
            const result = await tools.call(made.name, made.arguments);
            thread.push({
              role: 'tool',
              content: result.text,
              tool_name: made.name,
              ...(result.image ? { images: [result.image] } : {}),
            });
          }
          dropOldViews(thread);
        }
        throw new Error('The task took too many steps.');
      }
      if (onText) {
        let text = '';
        const parts = await local.chat({
          model,
          messages,
          stream: true,
          options,
        });
        for await (const { message } of parts) {
          thoughts.grow(message.thinking ?? '');
          if (message.content) onText((text += message.content));
        }
        return text;
      }
      const result = await local.chat({
        model,
        messages,
        stream: false,
        options,
      });
      counted(result);
      return result.message.content;
    },
  };
}

import type OpenAI from 'openai';
import type { Message, Ollama } from 'ollama';
import { reasons } from './models.js';
import {
  picturesIn,
  thinkingAloud,
  withoutPictures,
  type ModelAdapter,
  type ModelContext,
  type ModelMessage,
  type ModelTurn,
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

export function openaiAdapter(load: OpenAILoader = () => import('openai')): ModelAdapter {
  return {
    id: 'openai',
    async generate(
      { model, messages, effort },
      { apiKey, signal, tools, onText, onSearch, onThought },
    ) {
      const key = apiKey ?? process.env.OPENAI_API_KEY;
      if (!key) throw new Error('Add an OpenAI API key in Settings.');
      const { default: OpenAI } = await load();
      const client = new OpenAI({
        apiKey: key,
        baseURL: 'https://api.openai.com/v1',
        fetch: safeFetch,
        maxRetries: 0,
      });
      if (tools) {
        const thoughts = thinkingAloud(onThought);
        const thread: OpenAI.Chat.ChatCompletionMessageParam[] = messages.map(seen);
        for (let round = 0; round < maxToolRounds; round++) {
          const { choices } = await client.chat.completions.create(
            {
              model,
              messages: thread,
              store: false,
              max_completion_tokens: reasons(model) ? 16_384 : 4096,
              ...(effort && reasons(model) ? { reasoning_effort: effort } : {}),
              parallel_tool_calls: false,
              tools: tools.list.map(({ name, description, inputSchema }) => ({
                type: 'function' as const,
                function: { name, description, parameters: inputSchema },
              })),
            },
            { signal },
          );
          const message = choices[0]?.message;
          const calls = message?.tool_calls ?? [];
          if (!message || !calls.length) return message?.content || message?.refusal || '';
          thoughts.add(message.content ?? '');
          thread.push(message);
          const images: string[] = [];
          for (const call of calls) {
            const made = call.type === 'function' ? call.function : undefined;
            const result = await tools.call(
              made?.name ?? '',
              decodeArguments(made?.arguments ?? ''),
            );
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
      if (onSearch) {
        try {
          return await searched(client, { model, messages, effort }, { signal, onText, onSearch });
        } catch (error) {
          // Older models know no search. They still answer from what they know.
          if (!(error instanceof OpenAI.BadRequestError)) throw error;
        }
      }
      const request = {
        model,
        messages: messages.map(seen),
        store: false,
        // Thinking counts towards this limit and would otherwise leave no room for the reply.
        max_completion_tokens: reasons(model) ? 16_384 : 4096,
        ...(effort && reasons(model) ? { reasoning_effort: effort } : {}),
      };
      if (onText) {
        let text = '';
        const parts = await client.chat.completions.create(
          { ...request, stream: true },
          { signal },
        );
        for await (const { choices } of parts) {
          const delta = choices[0]?.delta;
          const more = delta?.content || delta?.refusal;
          if (more) onText((text += more));
        }
        return text;
      }
      const output = await client.chat.completions.create(request, { signal });
      const message = output.choices[0]?.message;
      return message?.content || message?.refusal || '';
    },
  };
}

export function ollamaAdapter(load: OllamaLoader = () => import('ollama')): ModelAdapter {
  return {
    id: 'ollama',
    async generate({ model, messages: given }, { signal, tools, onText, onThought }) {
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
      const thoughts = thinkingAloud(onThought);
      if (tools) {
        const thread: Message[] = [...messages];
        for (let round = 0; round < maxToolRounds; round++) {
          const { message } = await local.chat({
            model,
            messages: thread,
            stream: false,
            options: { num_predict: 2048, num_ctx: 32_768 },
            tools: tools.list.map(({ name, description, inputSchema }) => ({
              type: 'function',
              function: { name, description, parameters: inputSchema },
            })),
          });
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
      return result.message.content;
    },
  };
}

import { dropOldViews } from '../providers/api.js';
import { thinkingAloud, type ModelAdapter, type ModelMessage } from '../providers/registry.js';
import {
  maxelleSays as says,
  strengthOf,
  type ChatPart,
  type ChatRequest,
  type Strength,
} from '../sync/models.js';

export interface ModelService {
  /** Sends one request to the person's Maxelle account. */
  models(body: ChatRequest, signal: AbortSignal): Promise<Response>;
}

const maxRounds = 80;
/** After this many failed steps in a row the stronger model has a try. */
const mostFailures = 3;
const handOver = {
  name: 'use_stronger_model',
  description:
    'Hands this request to a stronger, slower model, which then continues instead of you. Call it first and alone when the request needs careful reasoning, maths, difficult code, a long or important text, or a plan with many dependent steps, and when you are stuck. Never call it for everyday chat, short texts, simple questions, tasks, the calendar or looking things up.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
};
/** What the service accepts. Older pictures make room for newer ones. */
const mostImages = 8;
const mostImageChars = 3_000_000;
const known = new Set<string>(Object.values(says));
const ours = (text: unknown) =>
  new Error(typeof text === 'string' && known.has(text) ? text : says.failed);

type Turn = ChatRequest['thread'][number];

const turnOf = ({ role, content, images }: ModelMessage): Turn =>
  role === 'assistant'
    ? { role: 'model', parts: [{ text: content }] }
    : {
        role: 'user',
        parts: [{ text: content }, ...(images ?? []).map(({ data }) => ({ image: data }))],
      };

function dropOldPictures(thread: Turn[]): void {
  let images = 0;
  let chars = 0;
  for (let at = thread.length - 1; at >= 0; at--)
    for (const part of [...thread[at]!.parts].reverse()) {
      if (!part.image) continue;
      images++;
      chars += part.image.length;
      if (images > mostImages || chars > mostImageChars) {
        delete part.image;
        part.text = '(An older view, left out.)';
      }
    }
}

async function* events(body: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  const decoder = new TextDecoder();
  let held = '';
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    held += decoder.decode(chunk, { stream: true });
    const lines = held.split('\n');
    held = lines.pop()!;
    for (const line of lines)
      if (line.startsWith('data:')) yield JSON.parse(line.slice(5)) as Record<string, unknown>;
  }
}

/**
 * Models of a Maxelle plan. The service holds the key and counts what is used. `auto` starts every
 * piece of work with the fast model, and moves to the strong one at most once.
 */
export function maxelleAdapter(service: ModelService): ModelAdapter {
  return {
    id: 'maxelle',
    async generate({ model, messages, effort }, { signal, tools, onText, onThought }) {
      const system = messages.flatMap((m) => (m.role === 'system' ? [m.content] : [])).join('\n\n');
      const thread = messages.filter((m) => m.role !== 'system').map(turnOf);
      const thoughts = thinkingAloud(onThought);
      const chosen = strengthOf(model);
      if (!chosen) throw new Error('Invalid provider or model.');
      let strength: Strength = chosen === 'auto' ? (effort === 'high' ? 'strong' : 'fast') : chosen;
      const round = async () => {
        const offered = [
          ...(tools?.list ?? []),
          ...(chosen === 'auto' && strength === 'fast' ? [handOver] : []),
        ];
        dropOldPictures(thread);
        const response = await service.models(
          {
            model: strength,
            thread,
            ...(system ? { system } : {}),
            ...(offered.length
              ? {
                  tools: offered.map(({ name, description, inputSchema }) => ({
                    name,
                    description,
                    inputSchema,
                  })),
                }
              : {}),
          },
          signal,
        );
        if (!response.ok || !response.body) {
          const answer = (await response.json().catch(() => undefined)) as
            | { error?: unknown }
            | undefined;
          throw response.status === 401 ? new Error(says.signIn) : ours(answer?.error);
        }
        const parts: ChatPart[] = [];
        let text = '';
        let thinking = false;
        for await (const event of events(response.body)) {
          if (event.error) throw ours(event.error);
          if (event.end) return { parts, text };
          const part = event.part as ChatPart | undefined;
          if (!part) continue;
          if (part.thought) {
            if (!thinking) thoughts.part();
            thinking = true;
            thoughts.grow(part.text ?? '');
          } else {
            thinking = false;
            if (part.text) {
              text += part.text;
              if (!tools) onText?.(text);
            }
          }
          // Pieces of text join, so a long answer stays one part.
          const last = parts.at(-1);
          if (part.thought && !part.signature) continue;
          if (part.text !== undefined && !part.signature && last?.text !== undefined)
            if (!last.signature) {
              last.text += part.text;
              continue;
            }
          parts.push({ ...part });
        }
        throw new Error(says.failed);
      };
      try {
        let failures = 0;
        for (let step = 0; step < maxRounds; step++) {
          const { parts, text } = await round();
          const calls = parts.flatMap((part) => (part.call ? [part.call] : []));
          if (calls.some(({ name }) => name === handOver.name)) {
            // What the fast model said on the way is left out, so the strong one starts clean.
            strength = 'strong';
            continue;
          }
          if (!tools || !calls.length) return text;
          thoughts.add(text);
          thread.push({ role: 'model', parts });
          const results: ChatPart[] = [];
          const pictures: ChatPart[] = [];
          for (const call of calls) {
            const result = await tools.call(call.name, call.args);
            results.push({
              result: {
                ...(call.id ? { id: call.id } : {}),
                name: call.name,
                text: result.text,
                ...(result.failed ? { failed: true } : {}),
              },
            });
            if (result.image) pictures.push({ image: result.image });
            failures = result.failed ? failures + 1 : 0;
          }
          thread.push({ role: 'user', parts: [...results, ...pictures] });
          if (chosen === 'auto' && failures >= mostFailures) strength = 'strong';
          dropOldViews(
            thread
              .flatMap((turn) => turn.parts)
              .flatMap((part) => (part.result ? [part.result] : []))
              .map((result) => ({
                role: 'tool',
                get content() {
                  return result.text;
                },
                set content(value) {
                  result.text = value as string;
                },
              })),
          );
        }
        throw new Error('The task took too many steps.');
      } catch (error) {
        signal.throwIfAborted();
        throw error;
      }
    },
  };
}

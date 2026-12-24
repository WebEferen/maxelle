/** A model provider that answers from a script, in the shape of the OpenAI chat API. */
import { answer, serve } from './serve.js';

export interface Asked {
  system: string;
  /** The last thing said by the person or returned by a tool. */
  last: string;
  messages: { role: string; content: string }[];
  stream: boolean;
}
export interface Reply {
  text?: string;
  /** Streamed one by one. The last one stays open while `open` is set. */
  chunks?: string[];
  /** Holds the stream after the first chunk until this settles. Without it the stream stays. */
  open?: boolean | Promise<unknown>;
  tool?: { name: string; args: object };
  /** Refuses the request with this HTTP status. */
  status?: number;
}
export type Script = (asked: Asked) => Reply | undefined;

/** The first step of a turn, where the app asks whether a connected service is needed. */
export const planning = (asked: Asked) => asked.system.startsWith('You decide whether a tool');

export async function fakeModel() {
  const scripts: Script[] = [];
  const asked: Asked[] = [];
  /** Streams that were still open when the app hung up. */
  let stopped = 0;
  const textOf = (content: unknown): string =>
    typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.map((part) => String((part as { text?: string }).text ?? '')).join('')
        : '';
  const server = await serve((request, body, response) => {
    if (request.url !== '/v1/chat/completions')
      return answer(response, request.url === '/v1/models' ? 200 : 400, {
        data: [{ id: 'gpt-4o-mini', object: 'model' }],
        error: { message: 'Not part of the fake.' },
      });
    const input = JSON.parse(body.toString()) as {
      messages: { role: string; content: unknown }[];
      stream?: boolean;
    };
    const messages = input.messages.map((m) => ({ role: m.role, content: textOf(m.content) }));
    const question: Asked = {
      system: messages[0]?.role === 'system' ? messages[0].content : '',
      last: messages.findLast((m) => m.role === 'user' || m.role === 'tool')?.content ?? '',
      messages,
      stream: !!input.stream,
    };
    asked.push(question);
    const reply = scripts.reduce<Reply | undefined>(
      (found, s) => found ?? s(question),
      undefined,
    ) ?? {
      text: planning(question) ? '{"action":"answer"}' : 'Noted.',
    };
    if (reply.status)
      return answer(response, reply.status, { error: { message: 'Refused by the script.' } });
    const calls = reply.tool && [
      {
        id: 'call_' + asked.length,
        type: 'function',
        function: { name: reply.tool.name, arguments: JSON.stringify(reply.tool.args) },
      },
    ];
    const chunks = reply.chunks ?? [reply.text ?? ''];
    const message = {
      role: 'assistant',
      content: chunks.join(''),
      ...(calls ? { tool_calls: calls } : {}),
    };
    if (!input.stream)
      return answer(response, 200, { choices: [{ index: 0, message, finish_reason: 'stop' }] });
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (content: string) =>
      response.write(
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content } }] })}\n\n`,
      );
    const end = () => response.end('data: [DONE]\n\n');
    if (!reply.open) {
      chunks.forEach(send);
      return end();
    }
    send(chunks[0]!);
    response.on('close', () => !response.writableEnded && stopped++);
    if (reply.open === true) return;
    void reply.open.then(() => {
      chunks.slice(1).forEach(send);
      end();
    });
  });
  return {
    ...server,
    asked,
    get stopped() {
      return stopped;
    },
    /** A later script wins. It returns nothing for what it does not answer. */
    on: (script: Script) => void scripts.unshift(script),
  };
}
export type FakeModel = Awaited<ReturnType<typeof fakeModel>>;

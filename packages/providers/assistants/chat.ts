import { otherAssistant } from '../catalog.js';
import { AssistantError, type AssistantTarget } from './contract.js';

const maxReply = 32000;
const maxStream = 4 * 1024 * 1024;

/** Only this computer. Returns the origin, so a path cannot send the key somewhere unexpected. */
export function localAddress(value: unknown): string {
  let url: URL | undefined;
  try {
    url = new URL(String(value).trim());
  } catch {
    url = undefined;
  }
  if (
    !url ||
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !['/', '/v1', '/v1/'].includes(url.pathname)
  )
    throw new AssistantError(
      400,
      'Enter an address on this computer, such as http://127.0.0.1:8642.',
    );
  return url.origin.replace('//localhost', '//127.0.0.1');
}

const nameOf = ({ driver }: AssistantTarget) => otherAssistant(driver.id)!.name;

async function send(
  target: AssistantTarget,
  path: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(target.address + path, {
      ...init,
      headers: { ...init.headers, Authorization: 'Bearer ' + target.key },
      redirect: 'error',
      signal: target.signal,
    });
  } catch {
    target.signal.throwIfAborted();
    throw new AssistantError(503, `${nameOf(target)} does not answer at ${target.address}.`);
  }
  if (response.ok) return response;
  await response.body?.cancel();
  const name = nameOf(target);
  if (response.status === 401 || response.status === 403)
    throw new AssistantError(403, `${name} did not accept the key.`);
  if (response.status === 404) throw new AssistantError(503, `Turn on the API of ${name} first.`);
  if (response.status === 409)
    throw new AssistantError(409, `${name} cannot continue this conversation.`);
  if (response.status === 429)
    throw new AssistantError(429, `${name} is getting too many requests. Try again soon.`);
  throw new AssistantError(503, `${name} could not answer (error ${response.status}).`);
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

function parse(text: string): Record<string, unknown> {
  try {
    return record(JSON.parse(text));
  } catch {
    return {};
  }
}

/** Whether anything answers there. The key is not sent. */
export async function assistantAnswers(address: string): Promise<boolean> {
  try {
    const response = await fetch(address + '/v1/models', {
      redirect: 'error',
      signal: AbortSignal.timeout(2000),
    });
    await response.body?.cancel();
    return true;
  } catch {
    return false;
  }
}

/** Fails unless the address speaks the API and takes the key. */
export async function checkAssistant(target: AssistantTarget): Promise<void> {
  const response = await send(target, '/v1/models');
  if (!Array.isArray(parse(await response.text()).data))
    throw new AssistantError(503, `The address did not answer like ${nameOf(target)}.`);
}

/** The first choice of a reply or of one piece of it. Tool calls and reasoning are not read. */
function choiceOf(target: AssistantTarget, value: Record<string, unknown>) {
  const choice = record((Array.isArray(value.choices) ? value.choices : [])[0]);
  const reason = choice.finish_reason;
  if (value.error || reason === 'error' || reason === 'cancelled')
    throw new AssistantError(503, `${nameOf(target)} reported that the task failed.`);
  const { content } = record(choice.delta ?? choice.message);
  return { text: typeof content === 'string' ? content : '', ended: typeof reason === 'string' };
}

/** Server-sent events. Named events, such as tool progress of Hermes, and comments are skipped. */
async function readStream(
  target: AssistantTarget,
  body: ReadableStream<Uint8Array>,
  onText: (text: string) => void,
): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  let rest = '';
  let size = 0;
  let named = false;
  let ended = false;
  const reader = body.getReader();
  for (;;) {
    const { value: chunk, done } = await reader.read().catch((error: unknown) => {
      target.signal.throwIfAborted();
      throw error;
    });
    if (done) break;
    size += chunk.byteLength;
    if (size > maxStream) throw new AssistantError(502, 'The reply was too long.');
    const lines = (rest + decoder.decode(chunk, { stream: true })).split(/\r?\n/);
    rest = lines.pop() ?? '';
    for (const line of lines) {
      if (!line) named = false;
      else if (line.startsWith('event:')) named = line.slice(6).trim() !== 'message';
      if (named || !line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return text;
      const piece = choiceOf(target, parse(data));
      ended ||= piece.ended;
      if (piece.text && text.length < maxReply) {
        text = (text + piece.text).slice(0, maxReply);
        onText(text);
      }
    }
  }
  if (ended) return text;
  throw new AssistantError(502, `${nameOf(target)} closed the connection before the reply ended.`);
}

/** Sends what the person wrote and nothing else. The session on the other side keeps the rest. */
export async function askAssistant(
  target: AssistantTarget,
  session: string,
  message: string,
  onText: (text: string) => void = () => {},
): Promise<string> {
  const { headers, body } = target.driver.session(session);
  const response = await send(target, '/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({
      model: otherAssistant(target.driver.id)!.model,
      messages: [{ role: 'user', content: message }],
      stream: true,
      ...body,
    }),
  });
  const streamed = response.headers.get('content-type')?.includes('text/event-stream');
  const text =
    streamed && response.body
      ? await readStream(target, response.body, onText)
      : choiceOf(target, parse(await response.text())).text.slice(0, maxReply);
  if (!text.trim()) throw new AssistantError(502, `${nameOf(target)} returned an empty reply.`);
  return text;
}

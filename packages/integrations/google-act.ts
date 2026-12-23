import { randomUUID } from 'node:crypto';
import type { ActCall } from './acts.js';
import { isObject, type JsonObject } from './contracts.js';
import { ApiError } from './errors.js';
import { failedAct, publicFetch, refusal, type McpSource, type TransportFactory } from './mcp.js';

// Before an act Google asks the person its own question, over a protocol the MCP package
// does not speak yet. Only the person may answer it, so it always goes to the window:
// https://developers.google.com/workspace/guides/mcp-elicitation
const protocol = '2026-07-28';
const meta = {
  'io.modelcontextprotocol/protocolVersion': protocol,
  'io.modelcontextprotocol/clientInfo': { name: 'maxelle-desktop', version: '0.1.0' },
  'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } },
};
const lifetime = 30 * 60_000;

export interface ServiceQuestion {
  id: string;
  title: string;
  /** Markdown of the service. */
  text: string;
  choices: { value: string; label: string }[];
}
export type GoogleOutcome =
  | { result: JsonObject }
  | { question: ServiceQuestion }
  | { declined: true };
interface Waiting {
  url: string;
  source: string;
  call: ActCall;
  key: string;
  field: string;
  state: unknown;
  choices: string[];
  until: number;
}

export const asksItself = ({ url }: McpSource) => new URL(url).hostname.endsWith('.googleapis.com');

/** One JSON-RPC answer, sent plainly or as an event stream. */
export function rpcAnswer(type: string, body: string): JsonObject {
  const parts = type.includes('text/event-stream')
    ? body.split(/\r?\n\r?\n/).map((event) =>
        event
          .split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n'),
      )
    : [body];
  for (const part of parts) {
    let message: unknown;
    try {
      message = JSON.parse(part);
    } catch {
      continue;
    }
    if (isObject(message) && ('result' in message || 'error' in message)) return message;
  }
  throw new ApiError(502, 'Google sent an answer the app does not understand.');
}

function questionOf(result: JsonObject) {
  const requests = isObject(result.inputRequests) ? Object.entries(result.inputRequests) : [];
  const [key, request] = requests[0] ?? [];
  const params = isObject(request) && isObject(request.params) ? request.params : {};
  const schema = isObject(params.requestedSchema) ? params.requestedSchema : {};
  const fields = isObject(schema.properties) ? Object.entries(schema.properties) : [];
  const [field, about] = fields[0] ?? [];
  const values: unknown[] = isObject(about) && Array.isArray(about.enum) ? about.enum : [];
  const names: unknown[] = isObject(about) && Array.isArray(about.enumNames) ? about.enumNames : [];
  const choices = values.slice(0, 8).flatMap((value, index) => {
    const label = names[index];
    return typeof value === 'string'
      ? [{ value, label: typeof label === 'string' ? label.slice(0, 80) : value }]
      : [];
  });
  // Anything but one plain choice is a form this card cannot show honestly.
  if (!key || !field || requests.length > 1 || fields.length > 1 || !choices.length)
    throw new ApiError(502, 'Google asked something the app cannot show. Nothing was done.');
  const words = (value: unknown, most: number) =>
    typeof value === 'string' ? value.slice(0, most) : '';
  const title = isObject(about) ? words(about.title, 300) : '';
  return { key, field, choices, title, text: words(params.message, 30_000) };
}

/** Keeps what Google asked until the person answers. The window only ever sees an id. */
export function createGoogleActs(
  transport: TransportFactory = (url, deadline) =>
    publicFetch(deadline, (to) => {
      if (to.href !== url) throw new ApiError(400, 'MCP tried to use an unconfigured endpoint.');
    }),
  now = Date.now,
) {
  const waiting = new Map<string, Waiting>();

  async function send(
    source: McpSource,
    token: string,
    params: ActCall & JsonObject,
  ): Promise<JsonObject> {
    const { href } = new URL(source.url);
    const response = await transport(href, AbortSignal.timeout(60_000))(href, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': protocol,
        'Mcp-Method': 'tools/call',
        'Mcp-Name': params.name,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { ...params, _meta: meta },
      }),
    });
    const body = await response.text();
    if (response.status === 401 || response.status === 403)
      throw Object.assign(new Error(body), { code: response.status });
    const { result, error } = rpcAnswer(response.headers.get('content-type') ?? '', body);
    if (isObject(result)) return result;
    throw new Error(
      isObject(error) && typeof error.message === 'string'
        ? error.message
        : `status ${response.status}`,
    );
  }

  async function run(
    source: McpSource,
    sourceId: string,
    token: unknown,
    call: ActCall,
    reply: JsonObject = {},
  ): Promise<GoogleOutcome> {
    if (typeof token !== 'string' || !token)
      throw new ApiError(400, 'Enter an access token or sign in to this integration.');
    try {
      const result = await send(source, token, { ...call, ...reply });
      if (result.resultType === 'input_required') {
        const { key, field, ...question } = questionOf(result);
        const id = randomUUID();
        for (const [old, { until }] of waiting) if (until < now()) waiting.delete(old);
        waiting.set(id, {
          url: source.url,
          source: sourceId,
          call,
          key,
          field,
          state: result.requestState,
          choices: question.choices.map(({ value }) => value),
          until: now() + lifetime,
        });
        return { question: { id, ...question } };
      }
      if (result.isError) {
        if (JSON.stringify(result).includes('UserDeniedAction')) return { declined: true };
        const first: unknown = Array.isArray(result.content) ? result.content[0] : undefined;
        throw new Error(
          isObject(first) && typeof first.text === 'string' ? first.text : 'no reason given',
        );
      }
      return { result };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw (
        refusal(error, source) ??
        new ApiError(502, failedAct(error instanceof Error ? error.message : 'no reason given'))
      );
    }
  }

  return {
    start: (source: McpSource, sourceId: string, token: unknown, call: ActCall) =>
      run(source, sourceId, token, call),
    /** One question takes one answer, and only one it offered. */
    async answer(source: McpSource, sourceId: string, token: unknown, id: string, choice: string) {
      const asked = waiting.get(id);
      if (!asked || asked.source !== sourceId || asked.url !== source.url || asked.until < now())
        throw new ApiError(409, 'This question is no longer open. Nothing was done.');
      if (!asked.choices.includes(choice))
        throw new ApiError(400, 'That is not one of the answers.');
      waiting.delete(id);
      const outcome = await run(source, sourceId, token, asked.call, {
        requestState: asked.state,
        inputResponses: {
          [asked.key]: { action: 'accept', content: { [asked.field]: choice } },
        },
      });
      return choice === 'DENY_ONCE' ? ({ declined: true } as const) : outcome;
    },
  };
}

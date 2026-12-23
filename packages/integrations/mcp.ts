import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import https from 'node:https';
import type { IncomingMessage } from 'node:http';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import {
  isObject,
  type JsonObject,
  type ReadTool,
  type McpManifest,
  type IntegrationRecord,
} from './contracts.js';
import type { JsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/types.js';
import type { Client as SdkClient } from '@modelcontextprotocol/sdk/client/index.js';
import type { StreamableHTTPClientTransport as SdkTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { openAppleApp } from './apple.js';
import { ApiError, checkUrl, readable } from './catalog.js';

export type McpSource = Pick<IntegrationRecord, 'provider' | 'url'>;
export type McpOperation = 'test' | 'tools' | 'call' | 'act';
export type OperationResult =
  | { ok: true; detail: string }
  | { tools: ReadTool[] }
  | { result: JsonObject };
interface CallOptions {
  signal: AbortSignal;
  timeout: number;
}
export interface McpConnection {
  listTools(params: { cursor?: string }, options: CallOptions): Promise<unknown>;
  callTool(
    params: { name: string; arguments: JsonObject },
    schema: undefined,
    options: CallOptions,
  ): Promise<unknown>;
  close(): Promise<void>;
}
export type McpFactory = (
  source: McpSource,
  token: string | undefined,
  deadline: AbortSignal,
  manifest?: McpManifest,
) => Promise<McpConnection>;
export type TransportFactory = (endpoint: string, deadline: AbortSignal) => FetchLike;

/** Services with a few hundred tools describe them in more than one megabyte. */
const largestResponse = 8 * 1024 * 1024;

const excluded = new BlockList();
for (const [prefix, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  excluded.addSubnet(prefix, bits, 'ipv4');
for (const [prefix, bits] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as const)
  excluded.addSubnet(prefix, bits, 'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  return family === 4
    ? !excluded.check(address, 'ipv4')
    : family === 6 && globalV6.check(address, 'ipv6') && !excluded.check(address, 'ipv6');
}

// A pull-driven body preserves SSE streaming and cancels the HTTP socket with its reader.
function responseBody(response: IncomingMessage): ReadableStream<Uint8Array> {
  const chunks = response[Symbol.asyncIterator]();
  let received = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await chunks.next();
        if (next.done) {
          controller.close();
          return;
        }
        const bytes: unknown = next.value;
        if (!(bytes instanceof Uint8Array)) throw new Error('Invalid remote response.');
        received += bytes.byteLength;
        if (received > largestResponse) throw new Error('Remote response too large.');
        controller.enqueue(bytes);
      } catch (error) {
        response.destroy();
        controller.error(error);
      }
    },
    cancel() {
      response.destroy();
    },
  });
}

function endpointFetch(endpoint: string, deadline: AbortSignal): FetchLike {
  return publicFetch(deadline, (url) => {
    if (url.href !== endpoint)
      throw new ApiError(400, 'MCP tried to use an unconfigured endpoint.');
  });
}

// Validate every DNS answer and connect to a checked address in the same request.
// TLS still verifies the configured hostname. This fetch never follows a redirect.
export function publicFetch(deadline: AbortSignal, check: (url: URL) => void): FetchLike {
  return async (input, init = {}) => {
    const url = new URL(input);
    check(url);
    const signal = init.signal ? AbortSignal.any([deadline, init.signal]) : deadline;
    signal.throwIfAborted();
    const answers = await lookup(url.hostname, { all: true });
    if (!answers.length || !answers.every((answer) => isPublicAddress(answer.address)))
      throw new ApiError(400, 'MCP endpoints must resolve only to public addresses.');
    const pin = answers.find((answer) => answer.family === 4) ?? answers[0];
    if (!pin) throw new ApiError(400, 'MCP domain has no usable address.');
    const body = init.body instanceof URLSearchParams ? init.body.toString() : init.body;
    if (body != null && typeof body !== 'string' && !Buffer.isBuffer(body))
      throw new ApiError(400, 'Unsupported MCP request body.');
    return new Promise<Response>((resolve, reject) => {
      const req = https.request(
        url,
        {
          method: init.method ?? 'GET',
          headers: Object.fromEntries(new Headers(init.headers)),
          signal,
          agent: false,
          lookup(_name, options, done) {
            if (options.all) done(null, [pin]);
            else done(null, pin.address, pin.family);
          },
        },
        (res) => {
          const status = res.statusCode ?? 500;
          if (status >= 300 && status < 400) {
            res.destroy();
            reject(new ApiError(502, 'MCP redirects are disabled.'));
            return;
          }
          const headers = new Headers();
          for (const [key, value] of Object.entries(res.headers))
            if (value !== undefined)
              headers.set(key, Array.isArray(value) ? value.join(', ') : value);
          if ([204, 205, 304].includes(status)) {
            res.resume();
            resolve(new Response(null, { status, headers }));
            return;
          }
          resolve(new Response(responseBody(res), { status, headers }));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  };
}

export async function openMcpClient(
  source: McpSource,
  token: string | undefined,
  deadline: AbortSignal,
  manifest?: McpManifest,
  transportFetch: TransportFactory = endpointFetch,
): Promise<McpConnection> {
  if (manifest?.app) return openAppleApp(manifest.app);
  let Client: typeof SdkClient, StreamableHTTPClientTransport: typeof SdkTransport;
  try {
    ({ Client } = await import('@modelcontextprotocol/sdk/client/index.js'));
    ({ StreamableHTTPClientTransport } =
      await import('@modelcontextprotocol/sdk/client/streamableHttp.js'));
  } catch {
    throw new ApiError(
      503,
      'Install the optional @modelcontextprotocol/sdk dependency and restart the runtime.',
    );
  }
  const url = checkUrl(source.url);
  const headers: Record<string, string> = { ...manifest?.headers };
  if (token)
    headers.Authorization =
      manifest?.basicAuth && /^[^:@]+@[^:]+:./.test(token)
        ? `Basic ${Buffer.from(token).toString('base64')}`
        : `Bearer ${token}`;
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    fetch: transportFetch(url, deadline),
    requestInit: { headers },
  });
  const client = new Client(
    { name: 'maxelle-desktop', version: '0.1.0' },
    {
      capabilities: {},
      // One broken description would make the package drop every tool. Results are never trusted.
      jsonSchemaValidator: {
        getValidator:
          <T>(): JsonSchemaValidator<T> =>
          (input) => ({ valid: true, data: input as T, errorMessage: undefined }),
      },
    },
  );
  try {
    await client.connect(transport, { timeout: 10000 });
    return client;
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
}

async function toolsFrom(
  client: McpConnection,
  offered: (tool: unknown) => boolean,
  signal: AbortSignal,
): Promise<ReadTool[]> {
  const tools: ReadTool[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 8; page++) {
    const result = await client.listTools(cursor ? { cursor } : {}, { signal, timeout: 10000 });
    if (
      !isObject(result) ||
      !Array.isArray(result.tools) ||
      (result.nextCursor !== undefined && typeof result.nextCursor !== 'string')
    )
      throw new ApiError(502, 'Invalid remote tool catalog.');
    const entries: unknown[] = result.tools;
    for (const entry of entries)
      if (
        isObject(entry) &&
        typeof entry.name === 'string' &&
        offered(entry) &&
        !tools.some((t) => t.name === entry.name)
      )
        tools.push({
          name: entry.name,
          description:
            typeof entry.description === 'string' ? entry.description.slice(0, 2000) : '',
          ...(isObject(entry.inputSchema) ? { inputSchema: entry.inputSchema } : {}),
          readOnly: true,
        });
    cursor = result.nextCursor;
    if (!cursor) return tools;
  }
  throw new ApiError(502, 'Remote server exceeded the tool catalog page limit.');
}

/** Only for our own scripts: a remote server could write anything here. */
function spoken(result: JsonObject): string {
  const first: unknown = Array.isArray(result.content) ? result.content[0] : undefined;
  return isObject(first) && typeof first.text === 'string' ? first.text : 'Could not read the app.';
}

/** Says why a server turned us away. Its own words never reach the person, only ours. */
export function refusal(error: unknown, { url }: McpSource): ApiError | undefined {
  if (!(error instanceof Error) || !('code' in error)) return undefined;
  if (error.code !== 401 && error.code !== 403) return undefined;
  if (!new URL(url).hostname.endsWith('.googleapis.com'))
    return new ApiError(
      502,
      'This service did not accept the sign-in or the key. Connect it again.',
    );
  if (/"SERVICE_DISABLED"|has not been used in project/.test(error.message))
    return new ApiError(
      502,
      'Google has this service turned off for the app. In Google Cloud, enable its API and its MCP API, wait a few minutes and sign in again.',
    );
  return new ApiError(
    502,
    error.code === 401
      ? 'Google did not accept the sign-in. In Google Cloud, open the OAuth client and turn on its use for an AI-powered agent, then sign in again.'
      : 'Google did not give access. In Google Cloud, check that its API and its MCP API are both enabled. If they are, sign in again and allow everything on the Google page.',
  );
}

/** Names what went wrong without repeating the server. */
function problem(error: unknown): string {
  const { name, message, code } = error as { name?: string; message?: string; code?: unknown };
  if (message?.includes('response too large'))
    return 'This service sent more than the app can read at once.';
  if (name === 'TimeoutError' || name === 'AbortError' || code === -32001)
    return 'This service took too long to answer. Try again.';
  if (name === 'ZodError' || name === '$ZodError')
    return 'This service answered in a way the app does not understand.';
  if (typeof code === 'number' && code >= 400 && code < 600)
    return `This service answered with an error (${code}). Try again later.`;
  return 'MCP request failed. Check connectivity, credentials and endpoint compatibility.';
}

/** Shown only on the card the person approved, so it may carry the service's own words. */
export const failedAct = (reason: string) =>
  `The service did not do it: ${reason.replace(/[\s\x00-\x1f\x7f]+/g, ' ').slice(0, 240)}`;

export async function mcpOperation(
  source: McpSource,
  token: unknown,
  operation: McpOperation,
  input: JsonObject,
  createClient: McpFactory = openMcpClient,
  manifest?: McpManifest,
): Promise<OperationResult> {
  if (manifest?.requiresToken && !token)
    throw new ApiError(400, 'Enter an access token or sign in to this integration.');
  if (
    token !== undefined &&
    (typeof token !== 'string' || token.length > 16_384 || /[\s\x00-\x1f\x7f]/.test(token))
  )
    throw new ApiError(400, 'Invalid bearer token.');
  // The first read on a Mac waits for the person to answer the system question.
  const deadline = AbortSignal.timeout(manifest?.app || operation === 'act' ? 60_000 : 18_000);
  let client: McpConnection | undefined;
  try {
    client = await createClient(source, token, deadline, manifest);
    // An approved act looks for its one tool. Everything else sees only tools that read.
    const tools = await toolsFrom(
      client,
      (tool) =>
        operation === 'act' ? isObject(tool) && tool.name === input.name : readable(tool, manifest),
      deadline,
    );
    // On a Mac only a real read shows whether the system allows it.
    if (operation === 'test' && manifest?.app && tools[0]) {
      const tried = await client.callTool(
        { name: tools[0].name, arguments: { query: 'Maxelle', limit: 1 } },
        undefined,
        { signal: deadline, timeout: 60_000 },
      );
      if (isObject(tried) && tried.isError) throw new ApiError(502, spoken(tried));
    }
    if (operation === 'test')
      return { ok: true, detail: `Connected. ${tools.length} available read tools.` };
    if (operation === 'tools') return { tools };
    if (typeof input.name !== 'string' || !tools.some((t) => t.name === input.name))
      throw operation === 'act'
        ? new ApiError(403, 'This service does not allow that for your account.')
        : new ApiError(403, 'This tool is not available for a read-only call.');
    const args = input.arguments ?? {};
    if (!isObject(args)) throw new ApiError(400, 'Tool arguments must be a JSON object.');
    const result = await client.callTool({ name: input.name, arguments: args }, undefined, {
      signal: deadline,
      timeout: operation === 'act' ? 45_000 : 10_000,
    });
    if (!isObject(result)) throw new ApiError(502, 'Invalid MCP result.');
    if (result.isError)
      throw new ApiError(
        502,
        manifest?.app
          ? spoken(result)
          : operation === 'act'
            ? failedAct(spoken(result))
            : 'The remote tool reported an error.',
      );
    if (JSON.stringify(result).length > 256 * 1024)
      throw new ApiError(502, 'Result is too large to display.');
    return { result };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const refused = refusal(error, source);
    if (refused) throw refused;
    if (operation === 'act' && error instanceof Error) {
      // The client complains about the shape of an answer only after the service did its work.
      if (/output schema|validate structured content/.test(error.message)) return { result: {} };
      throw new ApiError(502, failedAct(error.message));
    }
    throw new ApiError(502, problem(error));
  } finally {
    if (client) await client.close().catch(() => {});
  }
}

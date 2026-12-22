import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import https from 'node:https';
import { Readable, Transform } from 'node:stream';
import { ApiError, checkUrl, readable } from './catalog.js';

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
])
  excluded.addSubnet(prefix, bits, 'ipv4');
for (const [prefix, bits] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
])
  excluded.addSubnet(prefix, bits, 'ipv6');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
export function isPublicAddress(address) {
  const family = isIP(address);
  return family === 4
    ? !excluded.check(address, 'ipv4')
    : family === 6 && globalV6.check(address, 'ipv6') && !excluded.check(address, 'ipv6');
}

// Validate every DNS answer and connect to a checked address in the same request.
// TLS still verifies the configured hostname. This fetch never follows a redirect.
function endpointFetch(endpoint, deadline) {
  return async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href !== endpoint) throw new ApiError(400, 'MCP tried to use an unconfigured endpoint.');
    const signal = init.signal ? AbortSignal.any([deadline, init.signal]) : deadline;
    signal.throwIfAborted();
    const answers = await lookup(url.hostname, { all: true });
    if (!answers.length || !answers.every((answer) => isPublicAddress(answer.address)))
      throw new ApiError(400, 'MCP endpoints must resolve only to public addresses.');
    const pin = answers.find((answer) => answer.family === 4) ?? answers[0];
    const body = init.body;
    if (body != null && typeof body !== 'string' && !Buffer.isBuffer(body))
      throw new ApiError(400, 'Unsupported MCP request body.');
    return new Promise((resolve, reject) => {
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
            if (value !== undefined) headers.set(key, Array.isArray(value) ? value.join(', ') : value);
          if ([204, 205, 304].includes(status)) {
            res.resume();
            resolve(new Response(null, { status, headers }));
            return;
          }
          let count = 0;
          const limit = new Transform({
            transform(part, _enc, next) {
              count += part.length;
              next(count > 1024 * 1024 ? new Error('Remote response too large.') : null, part);
            },
          });
          res.on('error', (error) => limit.destroy(error));
          limit.on('error', () => res.destroy());
          resolve(new Response(Readable.toWeb(res.pipe(limit)), { status, headers }));
        },
      );
      req.on('error', reject);
      req.end(body);
    });
  };
}

export async function openMcpClient(source, token, deadline, manifest, transportFetch = endpointFetch) {
  let Client, StreamableHTTPClientTransport;
  try {
    ({ Client } = await import('@modelcontextprotocol/sdk/client/index.js'));
    ({ StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js'));
  } catch {
    throw new ApiError(
      503,
      'Install the optional @modelcontextprotocol/sdk dependency and restart the runtime.',
    );
  }
  const url = checkUrl(source.url);
  const headers = { ...manifest?.headers };
  if (token) headers.Authorization = `Bearer ${token}`;
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    fetch: transportFetch(url, deadline),
    requestInit: { headers },
  });
  const client = new Client({ name: 'jinx-desktop', version: '0.1.0' }, { capabilities: {} });
  try {
    await client.connect(transport, { timeout: 10000 });
    return client;
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
}

async function toolsFrom(client, manifest, signal) {
  const tools = [];
  let cursor;
  for (let page = 0; page < 8; page++) {
    const result = await client.listTools(cursor ? { cursor } : {}, { signal, timeout: 10000 });
    for (const entry of result.tools)
      if (readable(entry, manifest) && !tools.some((t) => t.name === entry.name))
        tools.push({
          name: entry.name,
          description: String(entry.description ?? '').slice(0, 2000),
          inputSchema: entry.inputSchema,
          readOnly: true,
        });
    cursor = result.nextCursor;
    if (!cursor) return tools;
  }
  throw new ApiError(502, 'Remote server exceeded the tool catalog page limit.');
}

export async function mcpOperation(source, token, operation, input, createClient = openMcpClient, manifest) {
  if (manifest?.requiresToken && !token)
    throw new ApiError(400, 'Enter an access token for this integration.');
  if (token && (typeof token !== 'string' || token.length > 4096 || /[\s\x00-\x1f\x7f]/.test(token)))
    throw new ApiError(400, 'Invalid bearer token.');
  const deadline = AbortSignal.timeout(18000);
  let client;
  try {
    client = await createClient(source, token, deadline, manifest);
    const tools = await toolsFrom(client, manifest, deadline);
    if (operation === 'test') return { ok: true, detail: `Connected. ${tools.length} available read tools.` };
    if (operation === 'tools') return { tools };
    if (!tools.some((t) => t.name === input.name))
      throw new ApiError(403, 'This tool is not available for a read-only call.');
    const args = input.arguments ?? {};
    if (!args || typeof args !== 'object' || Array.isArray(args))
      throw new ApiError(400, 'Tool arguments must be a JSON object.');
    const result = await client.callTool({ name: input.name, arguments: args }, undefined, {
      signal: deadline,
      timeout: 10000,
    });
    if (result.isError) throw new ApiError(502, 'The remote tool reported an error.');
    if (JSON.stringify(result).length > 256 * 1024)
      throw new ApiError(502, 'Result is too large to display.');
    return { result };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      502,
      'MCP request failed. Check connectivity, credentials and endpoint compatibility.',
    );
  } finally {
    if (client) await client.close().catch(() => {});
  }
}

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ToolAccess } from '../providers/registry.js';

/**
 * Offers the tools of one task to a vendor CLI over MCP. The address lives as long as the task,
 * listens on loopback only and needs a key made for that task.
 */
export async function hostTools(
  tools: Pick<ToolAccess, 'list' | 'call'>,
): Promise<{ url: string; token: string; close(): void }> {
  const [{ Server }, { StreamableHTTPServerTransport }, types] = await Promise.all([
    import('@modelcontextprotocol/sdk/server/index.js'),
    import('@modelcontextprotocol/sdk/server/streamableHttp.js'),
    import('@modelcontextprotocol/sdk/types.js'),
  ]);
  const token = randomBytes(32).toString('hex');
  const expected = Buffer.from('Bearer ' + token);
  const http = createServer((request, response) => {
    const given = Buffer.from(request.headers.authorization ?? '');
    const known = given.length === expected.length && timingSafeEqual(given, expected);
    if (request.headers.origin || !known || request.method !== 'POST') {
      response.writeHead(known ? 405 : 401).end();
      return;
    }
    const server = new Server(
      { name: 'maxelle', version: '1.0.0' },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler(types.ListToolsRequestSchema, () => ({
      tools: tools.list.map(({ name, description, inputSchema }) => ({
        name,
        description,
        inputSchema: { ...inputSchema, type: 'object' as const },
      })),
    }));
    server.setRequestHandler(types.CallToolRequestSchema, async ({ params }) => {
      const result = await tools.call(params.name, params.arguments ?? {});
      return {
        content: [
          { type: 'text' as const, text: result.text },
          ...(result.image
            ? [{ type: 'image' as const, data: result.image, mimeType: 'image/jpeg' }]
            : []),
        ],
        ...(result.failed ? { isError: true } : {}),
      };
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    response.on('close', () => {
      void transport.close();
      void server.close();
    });
    server
      .connect(transport)
      .then(() => transport.handleRequest(request, response))
      .catch(() => {
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
  });
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`,
    token,
    close() {
      http.close();
      http.closeAllConnections();
    },
  };
}

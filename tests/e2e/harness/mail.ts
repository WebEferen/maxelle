/** A mail service behind MCP, like Gmail: searching reads, sending changes something. */
import { answer, serve } from './serve.js';

export const mailOrigin = 'https://mail.example.com';
export const mailUrl = mailOrigin + '/mcp';

const tools = [
  {
    name: 'search_mail',
    title: 'Search mail',
    description: 'Searches the inbox.',
    annotations: { readOnlyHint: true },
    inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
  },
  {
    name: 'send_mail',
    title: 'Send mail',
    description: 'Sends a mail.',
    annotations: { readOnlyHint: false, destructiveHint: false },
    inputSchema: {
      type: 'object',
      properties: { to: { type: 'string' }, subject: { type: 'string' }, body: { type: 'string' } },
      required: ['to', 'subject', 'body'],
    },
  },
];

export async function fakeMail() {
  const sent: Record<string, unknown>[] = [];
  /** Each search, with the key it came with. */
  const searched: string[] = [];
  const server = await serve((request, body, response) => {
    if (request.method !== 'POST') return answer(response, 405);
    const { id, method, params } = JSON.parse(body.toString()) as {
      id?: number;
      method: string;
      params?: { protocolVersion?: string; name?: string; arguments?: Record<string, unknown> };
    };
    if (id === undefined) return answer(response, 202);
    let result: object = {};
    if (method === 'initialize')
      result = {
        protocolVersion: params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'e2e-mail', version: '1' },
      };
    if (method === 'tools/list') result = { tools };
    if (method === 'tools/call') {
      if (params?.name === 'send_mail') sent.push(params.arguments ?? {});
      else searched.push(String(request.headers.authorization));
      result = { content: [{ type: 'text', text: 'Done.' }] };
    }
    answer(response, 200, { jsonrpc: '2.0', id, result });
  });
  return { ...server, sent, searched };
}
export type FakeMail = Awaited<ReturnType<typeof fakeMail>>;

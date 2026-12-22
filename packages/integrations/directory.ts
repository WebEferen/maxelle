import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { checkUrl } from './catalog.js';
import { isObject, type FoundServer } from './contracts.js';
import { ApiError } from './errors.js';
import { publicFetch } from './mcp.js';

const host = 'registry.modelcontextprotocol.io';
const most = 6;

/** Only servers reachable by address. Packages that would run on this computer are left out. */
export function decodeDirectory(value: unknown, query: string): FoundServer[] {
  if (!isObject(value) || !Array.isArray(value.servers))
    throw new ApiError(502, 'The MCP directory sent an unexpected answer.');
  const found = new Map<string, FoundServer>();
  const entries: unknown[] = value.servers;
  for (const entry of entries) {
    const server = isObject(entry) && isObject(entry.server) ? entry.server : undefined;
    if (!server || typeof server.name !== 'string' || !Array.isArray(server.remotes)) continue;
    const remotes: unknown[] = server.remotes;
    for (const remote of remotes) {
      if (!isObject(remote) || remote.type !== 'streamable-http') continue;
      try {
        const url = checkUrl(remote.url);
        found.set(url, {
          url,
          name: String(server.title ?? server.name).slice(0, 80),
          description: String(server.description ?? '').slice(0, 200),
        });
      } catch {
        /* An address with a template or a private host cannot be used here. */
      }
    }
  }
  const word = query.toLowerCase().replace(/[^a-z0-9]/g, '');
  const own = ({ url }: FoundServer) => {
    const labels = new URL(url).hostname.split('.');
    return Number(labels.length <= 3 && labels.at(-2) === word);
  };
  return [...found.values()].sort((a, b) => own(b) - own(a)).slice(0, most);
}

export async function searchDirectory(
  query: string,
  fetchFor: (deadline: AbortSignal) => FetchLike = (deadline) =>
    publicFetch(deadline, (url) => {
      if (url.hostname !== host) throw new ApiError(400, 'Unexpected directory address.');
    }),
): Promise<FoundServer[]> {
  const text = query.trim();
  if (!text || text.length > 60) throw new ApiError(400, 'Name the service to look for.');
  const url = new URL(`https://${host}/v0/servers`);
  url.search = new URLSearchParams({ search: text, limit: '40', version: 'latest' }).toString();
  try {
    const response = await fetchFor(AbortSignal.timeout(12000))(url);
    if (!response.ok) throw new Error('Directory unavailable.');
    return decodeDirectory(await response.json(), text);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, 'The MCP directory is not reachable now.');
  }
}

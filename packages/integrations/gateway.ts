import {
  isObject,
  type ConnectorGateway,
  type ConnectorRegistry,
  type IntegrationStore,
  type McpManifest,
  type ReadTool,
} from './contracts.js';
import { ApiError } from './errors.js';
import { mcpOperation, type McpFactory } from './mcp.js';

const CACHE_MS = 60_000;
const MAX_CONNECTORS = 8;

export function mcpManifest(
  registry: ConnectorRegistry,
  provider: string,
): McpManifest | undefined {
  const manifest = registry.get(provider);
  if ((manifest && manifest.kind !== 'mcp') || (provider !== 'custom' && !manifest))
    throw new ApiError(409, 'Restore the connector manifest before using this integration.');
  return manifest;
}

export function createGateway(
  store: IntegrationStore,
  registry: ConnectorRegistry,
  createClient?: McpFactory,
): ConnectorGateway {
  const cache = new Map<string, { key: string; at: number; tools: Promise<ReadTool[]> }>();

  async function run(id: string, operation: 'tools' | 'call', input: Record<string, unknown>) {
    const source = store.get(id);
    if (source.kind !== 'mcp') throw new ApiError(400, 'This integration has no tools.');
    return mcpOperation(
      source,
      store.token(id),
      operation,
      input,
      createClient,
      mcpManifest(registry, source.provider),
    );
  }

  function list(id: string): Promise<ReadTool[]> {
    const key = `${store.get(id).nonce}\n${store.token(id) ?? ''}`;
    const hit = cache.get(id);
    if (hit && hit.key === key && Date.now() - hit.at < CACHE_MS) return hit.tools;
    const tools = run(id, 'tools', {}).then((result) => ('tools' in result ? result.tools : []));
    cache.set(id, { key, at: Date.now(), tools });
    return tools;
  }

  return {
    tools: () =>
      Promise.all(
        store
          .list()
          .filter((record) => record.kind === 'mcp')
          .slice(0, MAX_CONNECTORS)
          .map(async ({ id, name, provider }) => {
            try {
              return { id, name, provider, tools: await list(id) };
            } catch (error) {
              const reason = error instanceof ApiError ? error.message : 'Tool list failed.';
              return { id, name, provider, tools: [], error: reason };
            }
          }),
      ),
    async call(id, name, args) {
      const result = await run(id, 'call', { name, arguments: args });
      if (!('result' in result) || !isObject(result.result))
        throw new ApiError(502, 'Invalid MCP result.');
      return result.result;
    },
  };
}

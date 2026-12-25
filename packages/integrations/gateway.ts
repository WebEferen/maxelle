import {
  isObject,
  type ConnectorGateway,
  type ConnectorRegistry,
  type ConnectorTools,
  type IntegrationRecord,
  type IntegrationStore,
  type McpManifest,
} from './contracts.js';
import { ApiError } from './errors.js';
import { mcpOperation, type McpFactory } from './mcp.js';

const CACHE_MS = 60_000;
const MAX_CONNECTORS = 24;

export function mcpManifest(
  registry: ConnectorRegistry,
  provider: string,
): McpManifest | undefined {
  const manifest = registry.get(provider);
  const own = provider === 'custom' || provider === 'local';
  if ((manifest && manifest.kind !== 'mcp') || (!own && !manifest))
    throw new ApiError(409, 'Restore the connector manifest before using this integration.');
  return manifest;
}

type Listed = Pick<ConnectorTools, 'tools' | 'changes'>;

export function createGateway(
  store: IntegrationStore,
  registry: ConnectorRegistry,
  credential: (source: IntegrationRecord) => Promise<string | undefined>,
  createClient?: McpFactory,
  local?: (id: string) => McpFactory,
  builtin?: (id: string) => McpFactory | undefined,
  /** In the cloud nobody is there to approve a change, so agents only read. */
  mayChange = true,
): ConnectorGateway {
  const cache = new Map<string, { key: string; at: number; tools: Promise<Listed> }>();

  async function run(id: string, operation: 'tools' | 'call', input: Record<string, unknown>) {
    const source = store.get(id);
    if (source.kind !== 'mcp') throw new ApiError(400, 'This integration has no tools.');
    // A program gets its settings in its environment, never as a token.
    const program = source.provider === 'local';
    return mcpOperation(
      source,
      program ? undefined : await credential(source),
      operation,
      input,
      program ? local?.(id) : (builtin?.(id) ?? createClient),
      mcpManifest(registry, source.provider),
    );
  }

  function list(id: string): Promise<Listed> {
    const source = store.get(id);
    const key = `${source.nonce}\n${store.secret(source) ?? ''}`;
    const hit = cache.get(id);
    if (hit && hit.key === key && Date.now() - hit.at < CACHE_MS) return hit.tools;
    const tools = run(id, 'tools', {}).then((result) =>
      'tools' in result ? result : { tools: [] },
    );
    cache.set(id, { key, at: Date.now(), tools });
    // A program that was still starting must be asked again right away.
    if (source.provider === 'local')
      tools.catch(() => {
        if (cache.get(id)?.tools === tools) cache.delete(id);
      });
    return tools;
  }

  return {
    sources: () =>
      store
        .list()
        .filter((record) => record.kind === 'mcp')
        .slice(0, MAX_CONNECTORS)
        .map(({ id, name, provider }) => ({
          id,
          name,
          provider,
          about: registry.get(provider)?.description ?? '',
        })),
    async tools(id) {
      const { name, provider } = store.get(id);
      try {
        const { tools, changes } = await list(id);
        return { id, name, provider, tools, ...(mayChange && changes ? { changes } : {}) };
      } catch (error) {
        const reason = error instanceof ApiError ? error.message : 'Tool list failed.';
        return { id, name, provider, tools: [], error: reason };
      }
    },
    async call(id, name, args) {
      const result = await run(id, 'call', { name, arguments: args });
      if (!('result' in result) || !isObject(result.result))
        throw new ApiError(502, 'Invalid MCP result.');
      return result.result;
    },
  };
}

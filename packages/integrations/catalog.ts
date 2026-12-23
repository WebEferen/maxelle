import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { actKindsOf } from './acts.js';
import { ApiError } from './errors.js';
import { connectors } from './connectors/index.js';
import {
  isConnectorIcon,
  isLogo,
  isObject,
  type ConnectorDefinition,
  type ConnectorManifest,
  type ConnectorRegistry,
  type McpDefinition,
  type McpManifest,
} from './contracts.js';
export { ApiError };

export function checkUrl(raw: unknown): string {
  if (typeof raw !== 'string') throw new ApiError(400, 'Enter a public HTTPS MCP endpoint.');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ApiError(400, 'Enter a public HTTPS MCP endpoint.');
  }
  if (
    raw.length > 1024 ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.port ||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname) ||
    /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(url.hostname) ||
    /^[\d.]+$/.test(url.hostname)
  ) {
    throw new ApiError(
      400,
      'Use a public HTTPS domain on port 443, without embedded credentials or query parameters.',
    );
  }
  return url.href;
}

const presets = connectors.filter(
  (item) => item.kind !== 'mcp' || !item.app || process.platform === 'darwin',
);

function decodeManifest(entry: unknown): McpDefinition {
  if (!isObject(entry) || entry.kind !== 'mcp' || !Array.isArray(entry.readOnlyTools))
    throw new Error('Declarative manifests must specify MCP and an explicit read-tool list.');
  const { id, name, url, description, requiresToken, logo } = entry;
  if (
    typeof id !== 'string' ||
    typeof name !== 'string' ||
    typeof url !== 'string' ||
    (description !== undefined && typeof description !== 'string') ||
    (requiresToken !== undefined && typeof requiresToken !== 'boolean') ||
    (logo !== undefined && !isLogo(logo))
  )
    throw new Error('Invalid declarative connector metadata.');
  const names: unknown[] = entry.readOnlyTools;
  if (!names.every((item): item is string => typeof item === 'string'))
    throw new Error('Invalid read tool list.');
  return {
    id,
    name,
    kind: 'mcp',
    url,
    readOnlyTools: names,
    ...(description === undefined ? {} : { description }),
    ...(requiresToken === undefined ? {} : { requiresToken }),
    ...(logo === undefined ? {} : { logo }),
  };
}

export function createConnectorRegistry(
  additional: readonly ConnectorDefinition[] = [],
  manifestFile = process.env.MAXELLE_CONNECTORS_FILE,
): ConnectorRegistry {
  const manifests = new Map<string, ConnectorManifest>();
  function register(value: ConnectorDefinition) {
    if (
      !value ||
      typeof value.id !== 'string' ||
      value.id === 'custom' ||
      value.id === 'local' ||
      !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(value.id) ||
      manifests.has(value.id)
    )
      throw new Error('Invalid or duplicate connector manifest ID.');
    if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 100)
      throw new Error('Invalid connector manifest name.');
    if (value.logo !== undefined && !isLogo(value.logo))
      throw new Error('A logo is the d of one SVG path on a 24 by 24 grid.');
    if (value.icon !== undefined && !isConnectorIcon(value.icon))
      throw new Error('Unknown connector icon.');
    const name = value.name.trim();
    if (value.kind === 'mcp') {
      const names = Array.from(value.readOnlyTools ?? []);
      if (
        names.length > 250 ||
        names.some((item) => typeof item !== 'string' || !item || item.length > 180)
      )
        throw new Error('Invalid read tool list.');
      manifests.set(value.id, {
        ...value,
        name,
        url: value.app ? '' : checkUrl(value.url),
        readOnlyTools: new Set(names),
      });
    } else if (value.kind === 'webhook' || value.kind === 'github-webhook') {
      if (typeof value.verifyAndNormalize !== 'function')
        throw new Error('Webhook manifests require a verification function.');
      manifests.set(value.id, { ...value, name, url: '' });
    } else throw new Error('Unsupported connector manifest kind.');
  }
  for (const entry of [...presets, ...additional]) register(entry);
  if (manifestFile) {
    if (!isAbsolute(manifestFile) || statSync(manifestFile).size > 65536)
      throw new Error('Use an absolute connector manifest file under 64 KiB.');
    const extras: unknown = JSON.parse(readFileSync(manifestFile, 'utf8'));
    if (!Array.isArray(extras) || extras.length > 100)
      throw new Error('Expected an array of up to 100 MCP manifests.');
    for (const entry of extras) register(decodeManifest(entry));
  }
  return {
    get: (id) => manifests.get(id),
    catalog: [...manifests.values()].map((manifest) => {
      const { id, name, kind, url, description, requiresToken } = manifest;
      const mcp = kind === 'mcp' ? manifest : undefined;
      return {
        id,
        name,
        kind,
        url,
        description: (description ?? '').slice(0, 1024),
        requiresToken: !!requiresToken,
        access: mcp?.access ?? (requiresToken ? 'key' : 'open'),
        category: mcp?.category ?? 'work',
        ...(manifest.logo ? { logo: manifest.logo } : {}),
        ...(manifest.icon ? { icon: manifest.icon } : {}),
        ...(mcp?.guide ? { guide: mcp.guide } : {}),
        ...(mcp?.acts ? { acts: actKindsOf(mcp.acts) } : {}),
        ...('tokenHelp' in manifest && manifest.tokenHelp ? { tokenHelp: manifest.tokenHelp } : {}),
      };
    }),
  };
}

/** Where agents may prepare changes: not where money moves, on this Mac, or where we have acts. */
export const changeable = (manifest: McpManifest | undefined, url: string): boolean =>
  manifest?.changes !== false &&
  !manifest?.app &&
  !manifest?.acts &&
  !new URL(url).hostname.endsWith('.googleapis.com');

/** A tool that writes, by the server's own word or because it never promised only to read. */
export function changes(tool: unknown, manifest?: McpManifest): boolean {
  if (!isObject(tool) || typeof tool.name !== 'string' || !tool.name || tool.name.length > 180)
    return false;
  const flags = tool.annotations;
  if (flags !== undefined && !isObject(flags)) return false;
  if (tool.inputSchema !== undefined && !isObject(tool.inputSchema)) return false;
  return flags?.readOnlyHint !== true && !readable(tool, manifest);
}

export function readable(tool: unknown, manifest?: McpManifest): boolean {
  if (!isObject(tool) || typeof tool.name !== 'string' || !tool.name || tool.name.length > 180)
    return false;
  const flags = tool.annotations;
  if (flags !== undefined && !isObject(flags)) return false;
  if (flags?.destructiveHint !== undefined && typeof flags.destructiveHint !== 'boolean')
    return false;
  if (flags?.readOnlyHint !== undefined && typeof flags.readOnlyHint !== 'boolean') return false;
  if (tool.inputSchema !== undefined && !isObject(tool.inputSchema)) return false;
  if (flags?.destructiveHint === true) return false;
  return manifest && !manifest.readOnlyHinted
    ? manifest.readOnlyTools.has(tool.name) && flags?.readOnlyHint !== false
    : flags?.readOnlyHint === true;
}

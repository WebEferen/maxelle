import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { ApiError } from './errors.js';
import { appleServices, signInServices } from './services.js';
import { verifyGitHubWebhook } from './github-webhook.js';
import {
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

const githubTools = new Set([
  'get_me',
  'get_file_contents',
  'list_commits',
  'get_commit',
  'list_branches',
  'list_tags',
  'get_tag',
  'get_release_by_tag',
  'get_latest_release',
  'list_releases',
  'issue_read',
  'list_issues',
  'search_issues',
  'pull_request_read',
  'list_pull_requests',
  'search_pull_requests',
  'search_repositories',
  'search_code',
  'list_issue_types',
]);
const learnTools = new Set([
  'microsoft_docs_search',
  'microsoft_docs_fetch',
  'microsoft_code_sample_search',
]);
// Jira tools the v2 endpoint exposes directly. The generic executeRead router is left out
// because its target tool cannot be checked here.
const jiraTools = new Set([
  'atlassianUserInfo',
  'getAccessibleAtlassianResources',
  'getJiraIssue',
  'searchJiraIssuesUsingJql',
]);
const presets: ConnectorDefinition[] = [
  ...(process.platform === 'darwin' ? appleServices : []),
  ...signInServices,
  {
    id: 'github',
    name: 'GitHub MCP',
    kind: 'mcp',
    url: 'https://api.githubcopilot.com/mcp/',
    description: 'Read repository files, issues, and pull requests using a scoped GitHub token.',
    requiresToken: true,
    category: 'developer',
    readOnlyTools: githubTools,
    headers: { 'X-MCP-Readonly': 'true' },
  },
  {
    id: 'microsoft-learn',
    name: 'Microsoft Learn',
    kind: 'mcp',
    url: 'https://learn.microsoft.com/api/mcp',
    description: 'Search and read Microsoft technical documentation.',
    requiresToken: false,
    category: 'developer',
    readOnlyTools: learnTools,
  },
  {
    id: 'jira',
    name: 'Jira MCP',
    kind: 'mcp',
    url: 'https://mcp.atlassian.com/v2/mcp',
    description: 'Search and read Jira work items through the Atlassian MCP server.',
    requiresToken: true,
    tokenHelp:
      'Paste email:api_token for a personal token, or a service account API key. Give it only the read and search Jira scopes. Your Atlassian admin must allow API tokens.',
    basicAuth: true,
    access: 'sign-in',
    readOnlyTools: jiraTools,
  },
  {
    id: 'linear',
    name: 'Linear MCP',
    kind: 'mcp',
    url: 'https://mcp.linear.app/mcp/readonly',
    description: 'Read Linear issues and projects through the read-only Linear endpoint.',
    requiresToken: true,
    tokenHelp: 'Use a Linear API key that has only the Read permission.',
    access: 'sign-in',
    readOnlyTools: [],
    readOnlyHinted: true,
  },
  {
    id: 'github-webhook',
    name: 'GitHub webhooks',
    kind: 'github-webhook',
    description: 'Receive signed repository events through your HTTPS ingress.',
    requiresToken: false,
    verifyAndNormalize: verifyGitHubWebhook,
  },
];

function decodeManifest(entry: unknown): McpDefinition {
  if (!isObject(entry) || entry.kind !== 'mcp' || !Array.isArray(entry.readOnlyTools))
    throw new Error('Declarative manifests must specify MCP and an explicit read-tool list.');
  const { id, name, url, description, requiresToken } = entry;
  if (
    typeof id !== 'string' ||
    typeof name !== 'string' ||
    typeof url !== 'string' ||
    (description !== undefined && typeof description !== 'string') ||
    (requiresToken !== undefined && typeof requiresToken !== 'boolean')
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
      !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(value.id) ||
      manifests.has(value.id)
    )
      throw new Error('Invalid or duplicate connector manifest ID.');
    if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 100)
      throw new Error('Invalid connector manifest name.');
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
        ...('tokenHelp' in manifest && manifest.tokenHelp ? { tokenHelp: manifest.tokenHelp } : {}),
      };
    }),
  };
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

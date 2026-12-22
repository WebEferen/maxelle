import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { ApiError } from './errors.js';
import { verifyGitHubWebhook } from './github-webhook.js';
export { ApiError };

export function checkUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ApiError(400, 'Enter a public HTTPS MCP endpoint.');
  }
  if (
    typeof raw !== 'string' ||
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
const learnTools = new Set(['microsoft_docs_search', 'microsoft_docs_fetch', 'microsoft_code_sample_search']);
const presets = [
  {
    id: 'github',
    name: 'GitHub MCP',
    kind: 'mcp',
    url: 'https://api.githubcopilot.com/mcp/',
    description: 'Read repository files, issues, and pull requests using a scoped GitHub token.',
    requiresToken: true,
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
    readOnlyTools: learnTools,
  },
  {
    id: 'github-webhook',
    name: 'GitHub webhooks',
    kind: 'github-webhook',
    url: '',
    description: 'Receive signed repository events through your HTTPS ingress.',
    requiresToken: false,
    verifyAndNormalize: verifyGitHubWebhook,
  },
];

export function createConnectorRegistry(additional = [], manifestFile = process.env.JINX_CONNECTORS_FILE) {
  const manifests = new Map();
  function register(value) {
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
    if (!['mcp', 'github-webhook', 'webhook'].includes(value.kind))
      throw new Error('Unsupported connector manifest kind.');
    const url = value.kind === 'mcp' ? checkUrl(value.url) : '';
    if (value.kind !== 'mcp' && typeof value.verifyAndNormalize !== 'function')
      throw new Error('Webhook manifests require a verification function.');
    const names = Array.from(value.readOnlyTools ?? []);
    if (names.length > 250 || names.some((name) => typeof name !== 'string' || !name || name.length > 180))
      throw new Error('Invalid read tool list.');
    manifests.set(value.id, { ...value, url, name: value.name.trim(), readOnlyTools: new Set(names) });
  }
  for (const entry of presets) register(entry);
  for (const entry of additional) register(entry);
  if (manifestFile) {
    if (!isAbsolute(manifestFile) || statSync(manifestFile).size > 65536)
      throw new Error('Use an absolute connector manifest file under 64 KiB.');
    const extras = JSON.parse(readFileSync(manifestFile, 'utf8'));
    if (!Array.isArray(extras) || extras.length > 100)
      throw new Error('Expected an array of up to 100 MCP manifests.');
    for (const entry of extras) {
      if (entry.kind !== 'mcp' || !Array.isArray(entry.readOnlyTools))
        throw new Error('Declarative manifests must specify MCP and an explicit read-tool list.');
      const { id, name, kind, url, description, requiresToken, readOnlyTools } = entry;
      register({ id, name, kind, url, description, requiresToken, readOnlyTools });
    }
  }
  return {
    get: (id) => manifests.get(id),
    catalog: [...manifests.values()].map(({ id, name, kind, url, description, requiresToken }) => ({
      id,
      name,
      kind,
      url,
      description: String(description ?? '').slice(0, 1024),
      requiresToken: !!requiresToken,
    })),
  };
}

export function readable(tool, manifest) {
  if (typeof tool?.name !== 'string' || tool.name.length > 180 || tool.annotations?.destructiveHint === true)
    return false;
  if (manifest) return manifest.readOnlyTools.has(tool.name) && tool.annotations?.readOnlyHint !== false;
  return tool.annotations?.readOnlyHint === true;
}

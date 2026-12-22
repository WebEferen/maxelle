import type {
  ConnectorCatalogEntry,
  InboxEvent,
  InstalledIntegration,
} from '@maxelle/integrations/contracts';

export interface Part {
  role: 'tools' | 'events';
  entry?: ConnectorCatalogEntry;
  record?: InstalledIntegration;
}
export interface Service {
  key: string;
  name: string;
  description: string;
  parts: Part[];
}
export type Check = { state: 'checking' } | { state: 'ok' | 'failed'; detail: string };
export interface PartStatus {
  tone: 'ok' | 'warn' | 'failed' | 'idle';
  label: string;
  detail: string;
}

const summaries: Readonly<Record<string, string>> = {
  github: 'Read repositories, or receive their events as they happen.',
  jira: 'Search and read Jira work items.',
  linear: 'Read Linear issues and projects.',
  'microsoft-learn': 'Search Microsoft technical documentation.',
};

const role = (kind: InstalledIntegration['kind']) => (kind === 'mcp' ? 'tools' : 'events');

/** One entry per service: an MCP server and its `<id>-webhook` companion share it. */
export function services(
  catalog: readonly ConnectorCatalogEntry[],
  installed: readonly InstalledIntegration[],
): Service[] {
  const tools = new Set(catalog.filter((item) => item.kind === 'mcp').map((item) => item.id));
  const keyOf = (entry: ConnectorCatalogEntry) => {
    const base = entry.id.replace(/-webhook$/, '');
    return entry.kind !== 'mcp' && tools.has(base) ? base : entry.id;
  };
  const result = new Map<string, Service>();
  for (const entry of [...catalog].sort(
    (a, b) => Number(b.kind === 'mcp') - Number(a.kind === 'mcp'),
  )) {
    const key = keyOf(entry);
    const service = result.get(key) ?? {
      key,
      name: entry.name.replace(/ (?:MCP|webhooks?)$/, ''),
      description: summaries[key] ?? entry.description,
      parts: [],
    };
    service.parts.push({
      role: role(entry.kind),
      entry,
      record: installed.find((item) => item.provider === entry.id),
    });
    result.set(key, service);
  }
  const listed = new Set(catalog.map((item) => item.id));
  for (const record of installed)
    if (!listed.has(record.provider))
      result.set(record.id, {
        key: record.id,
        name: record.name,
        description: record.kind === 'mcp' ? 'Custom MCP server.' : 'Custom signed webhook.',
        parts: [{ role: role(record.kind), record }],
      });
  return [...result.values()];
}

/** Without the system key store, or when a sign-in ran out, a connector is left without access. */
export function needsToken(part: Part): boolean {
  return part.role === 'tools' && !!part.entry?.requiresToken && part.record?.hasToken === false;
}

export function partStatus(
  part: Part,
  check: Check | undefined,
  events: readonly InboxEvent[],
  time: (iso: string) => string,
): PartStatus {
  if (!part.record) return { tone: 'idle', label: 'Not set up', detail: '' };
  if (part.role === 'events') {
    const last = events.find((event) => event.sourceId === part.record?.id);
    return last
      ? { tone: 'ok', label: 'Receiving events', detail: 'Last one ' + time(last.receivedAt) }
      : { tone: 'idle', label: 'Waiting for the first delivery', detail: '' };
  }
  if (needsToken(part))
    return {
      tone: 'warn',
      label: part.entry?.access === 'key' ? 'Needs a token' : 'Needs signing in',
      detail: '',
    };
  if (check?.state === 'checking') return { tone: 'idle', label: 'Checking…', detail: '' };
  if (check?.state === 'ok') return { tone: 'ok', label: 'Connected', detail: check.detail };
  if (check?.state === 'failed') return { tone: 'failed', label: 'Failed', detail: check.detail };
  return part.entry?.category === 'mac'
    ? { tone: 'ok', label: 'Added', detail: 'Reads from this Mac when an agent needs it.' }
    : { tone: 'idle', label: 'Not checked', detail: '' };
}

/** The tile shows what needs attention first, then what works. */
export function serviceStatus(parts: readonly { part: Part; state: PartStatus }[]): PartStatus {
  const used = parts.filter(({ part }) => part.record).map(({ state }) => state);
  for (const tone of ['failed', 'warn', 'ok'] as const) {
    const found = used.find((state) => state.tone === tone);
    if (found) return found;
  }
  return used[0] ?? { tone: 'idle', label: 'Not connected', detail: '' };
}

export interface TokenGuide {
  label: string;
  placeholder: string;
  steps: string[];
}

const guides: Readonly<Record<string, TokenGuide>> = {
  github: {
    label: 'Fine-grained access token',
    placeholder: 'github_pat_…',
    steps: [
      'On github.com open Settings, Developer settings, Personal access tokens, Fine-grained tokens.',
      'Choose Generate new token and select only the repositories your team may read.',
      'Under repository permissions set Contents, Issues and Pull requests to Read-only.',
      'Generate the token and paste it below.',
    ],
  },
  jira: {
    label: 'Email and API token, or service account key',
    placeholder: 'you@company.com:api_token',
    steps: [
      'Open id.atlassian.com/manage-profile/security/api-tokens and choose Create API token with scopes.',
      'Select only the Jira read and search scopes.',
      'Paste your account email, a colon and the token, like you@company.com:token. A service account key goes in on its own.',
      'If it is rejected, ask your Atlassian admin to allow API tokens for the Atlassian MCP server.',
    ],
  },
  linear: {
    label: 'Linear API key',
    placeholder: 'lin_api_…',
    steps: [
      'In Linear open Settings, then Security & access.',
      'Under Personal API keys choose New API key.',
      'Give it only the Read permission.',
      'Create the key and paste it below.',
    ],
  },
};

const googleApis: Readonly<Record<string, string>> = {
  gmail: 'the Gmail API',
  'google-calendar': 'the Google Calendar API',
  'google-drive': 'the Google Drive API',
};
const googleSteps = (api: string): TokenGuide => ({
  label: 'Client ID',
  placeholder: '',
  steps: [
    `At console.cloud.google.com create a project, then enable ${api} and the MCP service next to it in the API Library.`,
    'Open Google Auth Platform, fill in the consent screen and add yourself as a test user.',
    'Under Clients create an OAuth client of the type Desktop app, and turn on the option for an AI-powered agent.',
    'Copy the client ID and the client secret here, then sign in with your Google account.',
  ],
});

export function tokenGuide(id: string, help = ''): TokenGuide {
  const google = googleApis[id];
  if (google) return googleSteps(google);
  return (
    guides[id] ?? {
      label: 'Access token',
      placeholder: '',
      steps: [help || 'Create a token with only the permissions this integration needs.'],
    }
  );
}

export function webhookSteps(kind: InstalledIntegration['kind'], route: string): string[] {
  return kind === 'github-webhook'
    ? [
        'Point a public HTTPS address at the route ' + route + ' on this computer.',
        'In your repository open Settings, Webhooks, Add webhook.',
        'Set Payload URL to that public address and Content type to application/json.',
        'Paste the signing secret below into Secret, then pick the events, for example Issues.',
      ]
    : [
        'Point a public HTTPS address at the route ' + route + ' on this computer.',
        'Configure the sender to deliver to that address.',
        'Sign deliveries with the secret below, in the format the sender and Maxelle share.',
      ];
}

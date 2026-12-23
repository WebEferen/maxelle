import { icon } from '@maxelle/design-system';
import {
  isLogo,
  type ConnectorCatalogEntry,
  type ConnectorGuide,
  type InboxEvent,
  type InstalledIntegration,
} from '@maxelle/integrations/contracts';
import { escapeText } from './view-helpers.js';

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
export type Check =
  | { state: 'checking'; detail?: string }
  | { state: 'ok' | 'failed'; detail: string };
export interface PartStatus {
  tone: 'ok' | 'warn' | 'failed' | 'idle';
  label: string;
  detail: string;
}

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
      description: entry.description,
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
        description:
          record.provider === 'local'
            ? 'A program on this computer.'
            : record.kind === 'mcp'
              ? 'Custom MCP server.'
              : 'Custom signed webhook.',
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
  if (check?.state === 'checking')
    return { tone: 'idle', label: 'Checking…', detail: check.detail ?? '' };
  if (check?.state === 'ok') return { tone: 'ok', label: 'Connected', detail: check.detail };
  if (check?.state === 'failed') return { tone: 'failed', label: 'Failed', detail: check.detail };
  if (part.record.provider === 'local')
    return { tone: 'idle', label: 'Added', detail: 'Starts when an agent needs it.' };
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

export function tokenGuide(
  entry?: Pick<ConnectorCatalogEntry, 'guide' | 'tokenHelp'>,
): ConnectorGuide {
  return (
    entry?.guide ?? {
      label: 'Access token',
      placeholder: '',
      steps: [
        entry?.tokenHelp || 'Create a token with only the permissions this integration needs.',
      ],
    }
  );
}

/** The service's logo, an icon of ours, or its first letter. */
export function connectorMark(entry: ConnectorCatalogEntry | undefined): string {
  if (!entry) return icon('mcp');
  if (isLogo(entry.logo))
    return `<svg aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="${entry.logo}"/></svg>`;
  if (entry.icon) return icon(entry.icon);
  return entry.kind === 'mcp'
    ? `<b class="mark-letter">${escapeText(entry.name.slice(0, 1).toUpperCase())}</b>`
    : icon('webhook');
}

export function webhookSteps({ kind, webhookUrl, webhookPath }: InstalledIntegration): string[] {
  const reach = webhookUrl
    ? []
    : [
        `Sign in to Maxelle in Settings and this webhook gets a public address. Or point one of your own at the route ${webhookPath ?? ''} on this computer.`,
      ];
  return kind === 'github-webhook'
    ? [
        ...reach,
        'In your repository open Settings, Webhooks, Add webhook.',
        `Paste ${webhookUrl ? 'the address below' : 'that address'} into Payload URL and set Content type to application/json.`,
        'Paste the signing secret below into Secret, then pick the events, for example Issues.',
      ]
    : [
        ...reach,
        `Configure the sender to deliver to ${webhookUrl ? 'the address below' : 'that address'}.`,
        'Sign deliveries with the secret below, in the format the sender and Maxelle share.',
      ];
}

import { integrationRequest, native } from '@maxelle/desktop-platform';
import type { Workspace } from '@maxelle/core';
import {
  isObject,
  type ConnectorCatalogEntry,
  type InboxEvent,
  type InstalledIntegration,
  type ReadTool,
} from '@maxelle/integrations/contracts';
import {
  action,
  button as controlButton,
  escapeText as e,
  field,
  icon,
  input as controlInput,
  titleBlock,
  toggle,
} from '@maxelle/design-system';
import type { IntegrationContext } from './types.js';
import type { Social } from './social.js';
import { postLog } from './views/social.js';
import {
  confirmRemoval,
  decodeCatalog,
  decodeCheck,
  decodeInbox,
  decodeInstall,
  decodeResult,
  decodeTools,
} from './integration-responses.js';
import {
  needsToken,
  partStatus,
  serviceStatus,
  services,
  connectorMark,
  tokenGuide,
  webhookSteps,
  type Check,
  type Part,
  type PartStatus,
  type Service,
} from './integration-catalog.js';
import { describeParameters, renderResult } from './integration-results.js';
import { deliveries, deliveryDialog, webhooksView } from './views/webhooks.js';
import { linkService, stopped } from './link-service.js';
import type { ChatConnector } from './slash-text.js';
import { toolIdeas } from './automation-ideas.js';

type InstallInput = { name?: string; url?: string; token?: string };
type SourcePayload = {
  id: string;
  name: string;
  provider: string;
  kind: InstalledIntegration['kind'];
  url?: string;
  token?: string;
};

const previewCatalog: ConnectorCatalogEntry[] = [
  {
    id: 'github',
    icon: 'github',
    name: 'GitHub',
    kind: 'mcp',
    url: 'https://api.githubcopilot.com/mcp/',
    description: 'Read repository information and approved tools.',
    requiresToken: true,
    access: 'key',
    category: 'developer',
  },
  {
    id: 'github-webhook',
    name: 'GitHub webhooks',
    kind: 'github-webhook',
    url: '',
    description: 'Receive repository events.',
    requiresToken: false,
    access: 'open',
    category: 'developer',
  },
  {
    id: 'jira',
    icon: 'jira',
    name: 'Jira MCP',
    kind: 'mcp',
    url: 'https://mcp.atlassian.com/v2/mcp',
    description: 'Search and read Jira work items through the Atlassian MCP server.',
    requiresToken: true,
    access: 'key',
    category: 'developer',
  },
  {
    id: 'linear',
    icon: 'linear',
    name: 'Linear MCP',
    kind: 'mcp',
    url: 'https://mcp.linear.app/mcp/readonly',
    description: 'Read Linear issues and projects through the read-only Linear endpoint.',
    requiresToken: true,
    access: 'key',
    category: 'developer',
  },
  {
    id: 'microsoft-learn',
    icon: 'learn',
    name: 'Microsoft Learn',
    kind: 'mcp',
    url: 'https://learn.microsoft.com/api/mcp',
    description: 'Search and read Microsoft technical documentation.',
    requiresToken: false,
    access: 'open',
    category: 'developer',
  },
];
let catalog = previewCatalog;
let installed: InstalledIntegration[] = [];
let events: InboxEvent[] = [];
let status: 'idle' | 'preview' | 'loading' | 'ready' | 'failed' = native ? 'idle' : 'preview';
let problem = '';
let inboxProblem = false;
let generation = 0;
const pending = new Set<string>();
let query = '';
let tab: 'connectors' | 'webhooks' = 'connectors';
/** The next look at this page starts with the webhooks. */
export const showWebhooks = (): void => {
  tab = 'webhooks';
};
let signing = 0;
const toolsById = new Map<string, ReadTool[]>();
const checks = new Map<string, Check>();
const inFlight = new Map<string, Promise<Check>>();

let posting: Social | undefined;
/** The X window shows its callback address and what was posted. */
export const showPosting = (social: Social): void => {
  posting = social;
};

const button = (cmd: string, label: string, id = '', css = 'soft', disabled = false) =>
  action('integration-' + cmd, label, { id, className: css, disabled });
const apiPath = (record: InstalledIntegration, suffix = '') =>
  '/v1/integrations/' + encodeURIComponent(record.id) + suffix;
const installFor = (provider: string) => installed.find((item) => item.provider === provider);
/** What agents can use right now. A connector that lost its token is not on the list. */
export const connectedProviders = (): ReadonlySet<string> =>
  new Set(
    allParts().flatMap((part) => (part.record && !needsToken(part) ? [part.record.provider] : [])),
  );
const findRecord = (id: string) => installed.find((item) => item.id === id);
const formatTime = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
};

export async function loadIntegrations(ctx: IntegrationContext): Promise<void> {
  const request = ++generation;
  if (!ctx.native) {
    status = 'preview';
    ctx.render();
    return;
  }
  status = 'loading';
  problem = '';
  ctx.render();
  try {
    const [config, inbox] = await Promise.allSettled([
      integrationRequest('GET', '/v1/integrations').then(decodeCatalog),
      integrationRequest('GET', '/v1/inbox').then(decodeInbox),
    ]);
    if (generation !== request) return;
    if (config.status !== 'fulfilled') throw config.reason;
    installed = config.value.integrations;
    catalog = config.value.catalog;
    events = inbox.status === 'fulfilled' ? inbox.value : [];
    inboxProblem = inbox.status === 'rejected';
    status = 'ready';
    document.dispatchEvent(new Event('maxelle:integrations'));
    checkInstalled(ctx);
  } catch {
    if (generation !== request) return;
    status = 'failed';
    problem = 'Maxelle could not reach the integrations service on this computer.';
  }
  ctx.render();
}

const redraw = (ctx: IntegrationContext) => {
  if (document.querySelector('.integrations-page')) ctx.render();
  // Only the status changes, so a half-typed token in the open window stays.
  for (const box of document.querySelectorAll<HTMLElement>('dialog .connector-status')) {
    const part = allParts().find((item) => item.record?.id === box.dataset.id);
    if (!part) continue;
    const state = stateOf(part);
    box.dataset.tone = state.tone;
    box.innerHTML = statusBody(state);
  }
};

function forgetCheck(id: string) {
  checks.delete(id);
  inFlight.delete(id);
}

/** Callers that arrive while a check runs share it. */
function runCheck(ctx: IntegrationContext, record: InstalledIntegration): Promise<Check> {
  const current = inFlight.get(record.id);
  if (current) return current;
  checks.set(record.id, { state: 'checking' });
  redraw(ctx);
  const test = async () => {
    for (;;) {
      const outcome = decodeCheck(await integrationRequest('POST', apiPath(record, '/test'), {}));
      if (!outcome.starting || inFlight.get(record.id) !== attempt) return outcome;
      checks.set(record.id, { state: 'checking', detail: outcome.detail });
      redraw(ctx);
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  };
  const attempt: Promise<Check> = test()
    .then(
      (outcome): Check => ({ state: outcome.ok ? 'ok' : 'failed', detail: outcome.detail }),
      (error: unknown): Check => ({
        state: 'failed',
        detail: error instanceof Error ? error.message : String(error),
      }),
    )
    .then((result) => {
      // Removal or new settings forget this attempt, so a late answer is dropped.
      if (inFlight.get(record.id) === attempt) {
        inFlight.delete(record.id);
        checks.set(record.id, result);
        redraw(ctx);
      }
      return result;
    });
  inFlight.set(record.id, attempt);
  return attempt;
}

function checkInstalled(ctx: IntegrationContext) {
  for (const part of services(catalog, installed).flatMap((service) => service.parts))
    // A test of an app on this Mac would open that app, and of a program would start it.
    if (
      part.entry?.category !== 'mac' &&
      part.record?.provider !== 'local' &&
      part.record?.kind === 'mcp' &&
      !needsToken(part) &&
      !checks.has(part.record.id)
    )
      runCheck(ctx, part.record).catch((error: unknown) => console.warn('Connection:', error));
}

function displayUrl(value: string) {
  try {
    const url = new URL(value);
    return url.origin + url.pathname;
  } catch {
    return '';
  }
}

const allParts = () => services(catalog, installed).flatMap((service) => service.parts);
const stateOf = (part: Part) =>
  partStatus(part, part.record && checks.get(part.record.id), events, formatTime);
const statusBody = (state: PartStatus) =>
  `<strong><i aria-hidden="true"></i>${e(state.label)}</strong>${state.detail ? `<small>${e(state.detail)}</small>` : ''}`;

const mark = ({ parts }: Service) =>
  `<span class="integration-mark" aria-hidden="true">${parts[0].entry || parts[0].role === 'tools' ? connectorMark(parts[0].entry) : icon('webhook')}</span>`;

function connectorTile(service: Service) {
  const state = serviceStatus(service.parts.map((part) => ({ part, state: stateOf(part) })));
  return `<li data-motion="service:${e(service.key)}" data-name="${e((service.name + ' ' + service.description).toLowerCase())}"><button type="button" class="connector" data-tone="${state.tone}" data-action="integration-open" data-id="${e(service.key)}" aria-haspopup="dialog">${mark(service)}<strong>${e(service.name)}</strong><span class="connector-state"><i aria-hidden="true"></i>${e(state.label)}</span></button></li>`;
}

const customTile = () =>
  `<li><button type="button" class="connector connector-new" data-action="integration-custom" data-id="" aria-haspopup="dialog"${status === 'ready' ? '' : ' disabled'}><span class="integration-mark" aria-hidden="true">${icon('plus')}</span><strong>Custom</strong><span class="connector-state">Any MCP server</span></button></li>`;

const groupOf = {
  mac: 'On this Mac',
  everyday: 'Everyday',
  work: 'Work',
  creative: 'Creative',
  developer: 'Developer',
} as const;
const groupNames = ['Connected', ...Object.values(groupOf)];

/** Hides tiles in place, so the field keeps its focus and the page does not redraw. */
export function filterIntegrations(root: ParentNode, typed = query): void {
  query = typed;
  const wanted = typed.trim().toLowerCase();
  for (const group of root.querySelectorAll<HTMLElement>('.connector-group:not([data-always])')) {
    let found = false;
    for (const tile of group.querySelectorAll<HTMLElement>('[data-name]')) {
      tile.hidden = !tile.dataset.name?.includes(wanted);
      found ||= !tile.hidden;
    }
    group.hidden = !found;
  }
}

const tabs = () =>
  `<div class="segmented-control" role="group" aria-label="Integrations view">${(
    [
      ['connectors', 'Connectors'],
      ['webhooks', 'Webhooks'],
    ] as const
  )
    .map(([id, label]) =>
      controlButton({
        label,
        variant: 'ghost',
        attrs: { 'data-action': 'integration-tab', 'data-id': id, 'aria-pressed': tab === id },
      }),
    )
    .join('')}</div>`;

const only = (role: Part['role']) =>
  services(catalog, installed)
    .map((service) => ({ ...service, parts: service.parts.filter((part) => part.role === role) }))
    .filter((service) => service.parts.length);

export function integrationView(state: Workspace) {
  const alerts =
    status === 'preview'
      ? '<p class="notice">Open the desktop app to install integrations and receive events.</p>'
      : status === 'failed'
        ? `<div class="notice" role="alert">${e(problem)} ${button('reload', 'Retry')}</div>`
        : status === 'loading'
          ? '<p class="integration-loading" role="status">Loading integrations…</p>'
          : '';
  const page = (body: string) =>
    `<section class="page integrations-page">${titleBlock('Integrations')}${tabs()}${body}</section>`;
  if (tab === 'webhooks')
    return page(
      `<p class="page-lead">Other services tell Maxelle when something changes. Here you see what came in and what an agent did with it.</p>${alerts}${
        status === 'ready'
          ? webhooksView(
              state,
              only('events').flatMap(({ parts }) =>
                parts.map((part) => ({ part, state: stateOf(part) })),
              ),
              events,
              { time: formatTime, failed: inboxProblem },
            )
          : ''
      }`,
    );
  const groups = new Map<string, Service[]>(groupNames.map((name) => [name, []]));
  for (const service of only('tools'))
    groups
      .get(
        service.parts.some((part) => part.record)
          ? 'Connected'
          : groupOf[service.parts[0].entry?.category ?? 'work'],
      )
      ?.push(service);
  return page(`
    <p class="page-lead">Pick a service to connect it, or ask an agent to do it in a conversation.</p>${alerts}
    <label class="connector-search"><input id="integration-search" type="search" autocomplete="off" placeholder="Find a service" aria-label="Find a service" value="${e(query)}"></label>
    ${[...groups]
      .filter(([, list]) => list.length)
      .map(
        ([name, list]) =>
          `<section class="connector-group"><h2>${name}</h2><ul class="connectors">${list.map(connectorTile).join('')}</ul></section>`,
      )
      .join('')}
    <section class="connector-group" data-always><h2>Your own</h2><ul class="connectors">${customTile()}</ul></section>`);
}

function requireReady(ctx: IntegrationContext) {
  if (!ctx.native || status !== 'ready')
    throw new Error('Open an available desktop integrations service to continue.');
}

function passwordField(required: boolean, guide = tokenGuide()) {
  return field(
    required ? guide.label : 'New access token (optional)',
    controlInput({
      type: 'password',
      name: 'token',
      attrs: {
        autocomplete: 'off',
        spellcheck: 'false',
        maxlength: 4096,
        required,
        placeholder: guide.placeholder,
      },
    }),
  );
}

const steps = (list: readonly string[]) =>
  `<ol class="guide-steps">${list.map((step) => `<li>${e(step)}</li>`).join('')}</ol>`;
const connect = (label: string) =>
  controlButton({ type: 'submit', variant: 'primary', label, className: 'primary' });

function openCustom(ctx: IntegrationContext) {
  ctx.modal(
    'Add a custom MCP server',
    `<form class="stack" id="integration-install" data-id="custom">${field(
      'Server name',
      controlInput({
        name: 'name',
        attrs: { required: true, maxlength: 80, placeholder: 'My MCP server' },
      }),
    )}${field(
      'HTTPS endpoint',
      controlInput({
        name: 'url',
        type: 'url',
        attrs: {
          required: true,
          placeholder: 'https://example.com/mcp',
          autocomplete: 'off',
          spellcheck: 'false',
        },
      }),
    )}${field(
      'Access token (optional)',
      controlInput({
        type: 'password',
        name: 'token',
        attrs: { autocomplete: 'off', spellcheck: 'false', maxlength: 4096 },
      }),
    )}<p class="integration-field-help">Use a trusted HTTPS endpoint. Tools marked read-only by a custom server still run on that server.</p>${connect('Connect')}</form>`,
  );
}

const partTitle = { tools: 'Tools your agents can read', events: 'Events in your inbox' } as const;

function connectorPart(service: Service, part: Part): string {
  const { record, entry } = part;
  const off = status !== 'ready';
  const heading = service.parts.length > 1 ? `<h3>${partTitle[part.role]}</h3>` : '';
  const wrap = (body: string) => `<section class="connector-part">${heading}${body}</section>`;
  const tokenForm = (kind: 'install' | 'update', id: string, label: string, name = '') => {
    const guide = tokenGuide(entry);
    return `<form class="stack" id="integration-${kind}" data-id="${e(id)}">${name ? `<input type="hidden" name="name" value="${e(name)}">` : ''}${passwordField(true, guide)}<p class="integration-field-help">Stored encrypted on this computer. It never reaches a model.</p><details class="connector-guide"><summary>Where do I get this?</summary>${steps(guide.steps)}</details>${controlButton({ type: 'submit', variant: 'primary', label, className: 'primary', disabled: off })}</form>`;
  };
  const signIn = (id: string) => {
    if (entry?.id === 'x') {
      const address = posting?.view?.callback || 'http://127.0.0.1:47831/oauth/callback';
      return `<form class="stack" id="integration-own-app" data-id="${e(id)}"><div class="x-callback"><strong>Callback address</strong><code>${e(address)}</code>${posting?.view ? action('social-copy', 'Copy address', { className: 'soft' }) : ''}</div>${field(
        'Client ID',
        controlInput({
          name: 'clientId',
          attrs: { required: true, maxlength: 200, autocomplete: 'off', spellcheck: 'false' },
        }),
      )}<p class="integration-field-help">Your own X app, so you pay X for your own use and set the limit there. There is no client secret.</p><details class="connector-guide" open><summary>What to set up at X</summary>${steps(tokenGuide(entry).steps)}</details><p class="small muted">Maxelle asks to read and write posts, upload pictures and stay signed in.</p>${connect('Sign in')}</form>`;
    }
    if (entry?.access === 'own-app') {
      const guide = tokenGuide(entry);
      return `<form class="stack" id="integration-own-app" data-id="${e(id)}">${(
        [
          ['clientId', 'Client ID'],
          ['clientSecret', 'Client secret'],
        ] as const
      )
        .map(([name, label]) =>
          field(
            label,
            controlInput({
              type: 'password',
              name,
              attrs: { required: true, maxlength: 500, autocomplete: 'off', spellcheck: 'false' },
            }),
          ),
        )
        .join(
          '',
        )}<p class="integration-field-help">Google lets in only registered apps, so you make a free one of your own. Both values are stored encrypted on this computer.</p><details class="connector-guide"><summary>Where do I get this?</summary>${steps(guide.steps)}</details>${connect('Sign in')}</form>`;
    }
    return (
      '<p class="small muted">You sign in on its own page. Maxelle never sees your password.</p>' +
      `<div class="integration-detail-actions">${button('sign-in', 'Sign in', id, 'primary', off)}</div>`
    );
  };
  const wayIn = (kind: 'install' | 'update', id: string, label: string, name = '') =>
    entry?.access === 'sign-in' || entry?.access === 'own-app'
      ? signIn(entry.id) +
        (entry.tokenHelp
          ? `<details class="connector-guide"><summary>Use a key instead</summary>${tokenForm(kind, id, label, name)}</details>`
          : '')
      : tokenForm(kind, id, label, name);
  if (!record) {
    const id = entry?.id ?? '';
    return wrap(
      entry?.requiresToken
        ? wayIn('install', id, 'Install and test')
        : (part.role === 'events'
            ? '<p class="small muted">Signed deliveries arrive as they happen. You get a secret and a route to set up at the source.</p>'
            : entry?.category === 'mac'
              ? '<p class="small muted">macOS asks for permission on the first read. Agents only read. A mail or an event they prepare waits for your click.</p>'
              : '<p class="small muted">No account or token needed.</p>') +
            `<div class="integration-detail-actions">${button('install', part.role === 'events' ? 'Install' : 'Install and test', id, 'primary', off)}</div>`,
    );
  }
  const state = stateOf(part);
  const lost = needsToken(part);
  const line = `<div class="connector-status" role="status" data-id="${e(record.id)}" data-tone="${state.tone}">${statusBody(state)}</div>`;
  const actions =
    part.role === 'tools'
      ? (lost
          ? ''
          : button('test', 'Test connection', record.id, 'primary', off) +
            button('tools', 'Browse tools', record.id, 'soft', off)) +
        (entry?.category === 'mac' || record.provider === 'local' || entry?.id === 'x'
          ? ''
          : button('edit', 'Settings', record.id, 'soft', off))
      : '';
  return wrap(
    line +
      (lost ? wayIn('update', record.id, 'Save and test', record.name) : '') +
      (record.command
        ? `<code>${e(record.command)}</code>${record.repository ? `<p class="small muted"><a class="md-link" href="${e(record.repository)}" rel="noreferrer">${e(record.repository)}</a></p>` : ''}`
        : part.role === 'tools'
          ? `<code>${e(displayUrl(record.url) || 'On this Mac')}</code>`
          : hookAddress(record)) +
      (lost ? '' : cloudPart(record)) +
      (entry?.id === 'x' && posting?.view?.posts.length
        ? `<h3>Posts</h3>${postLog(posting.view.posts)}`
        : '') +
      (entry?.id === 'producthunt'
        ? '<p class="small muted">Maxelle only reads here. A launch is submitted on producthunt.com.</p>'
        : '') +
      `<div class="integration-detail-actions">${actions}${button('remove', 'Remove', record.id, 'text-button', off)}</div>`,
  );
}

/** One sign-in for this computer and the cloud, so there is only a switch and no second sign-in. */
function cloudPart({ cloud, id }: InstalledIntegration): string {
  if (!cloud) return '';
  const closed = cloud === 'closed';
  return `<div class="connector-cloud">${toggle({
    label: 'Works in the cloud too',
    checked: cloud === 'on',
    attrs: {
      'data-integration-cloud': id,
      'aria-describedby': 'connector-cloud',
      disabled: closed,
    },
  })}<p class="small muted" id="connector-cloud">${
    closed
      ? 'Turn on “Work in the cloud when my computer is off” in Settings first.'
      : 'When your computer is off, Maxelle in the cloud reads it with the same sign-in. Our server can read that sign-in while it works.'
  }</p></div>`;
}

/** Settles before it is shown as done, because the sign-in moves. */
export async function integrationCloud(
  input: HTMLInputElement,
  ctx: IntegrationContext,
): Promise<void> {
  const record = findRecord(input.dataset.integrationCloud ?? '');
  if (!record) return;
  const on = input.checked;
  input.disabled = true;
  try {
    await integrationRequest('POST', apiPath(record, '/cloud'), { on });
    record.cloud = on ? 'on' : 'off';
    document.dispatchEvent(new Event('maxelle:integrations'));
    ctx.notice(on ? `${record.name} works in the cloud too.` : `${record.name} is back here only.`);
  } catch (error) {
    input.checked = !on;
    throw error;
  } finally {
    input.disabled = false;
  }
}

/** What the connected service is good for, one click away. */
function connectorIdeas(service: Service): string {
  const connected = connectedProviders();
  const own = new Set(service.parts.map((part) => part.entry?.id ?? ''));
  const rows = toolIdeas(connected)
    .filter((idea) => own.has(idea.provider))
    .map((idea) => action('automation-new', idea.title, { id: idea.title, className: 'soft' }));
  if (own.has('github-webhook') && connected.has('github-webhook'))
    rows.push(action('rule-configure', 'New issues become tasks', { className: 'soft' }));
  return rows.length
    ? `<section class="connector-part"><h3>Automations to try</h3><div class="integration-detail-actions">${rows.join('')}</div></section>`
    : '';
}

/** The service that was connected just now, so its calendar switch is offered once. */
let offered = '';
const calendarSwitches: Record<string, 'apple' | 'google'> = {
  'apple-calendar': 'apple',
  'google-calendar': 'google',
};
function calendarOffer(ctx: IntegrationContext, service: Service): string {
  const key = calendarSwitches[offered];
  if (!key || ctx.getState().calendars?.[key]) return '';
  if (!service.parts.some((part) => part.record?.provider === offered)) return '';
  return `<section class="connector-part"><p class="small muted">Maxelle can show these events in its own calendar. Agents can read them too.</p><div class="integration-detail-actions">${controlButton({ label: 'Show in Calendar', variant: 'ghost', className: 'soft', attrs: { 'data-action': 'cal-show', 'data-id': offered } })}</div></section>`;
}
/** The window of one service, opened from another page. */
export async function openService(provider: string, ctx: IntegrationContext): Promise<void> {
  await loadIntegrations(ctx);
  openConnector(ctx, keyOfProvider(provider));
}

/** Everything about one service in one window: install, settings and test. */
function openConnector(ctx: IntegrationContext, key: string) {
  const service = services(catalog, installed).find((item) => item.key === key);
  if (!service) throw new Error('This integration is no longer available.');
  ctx.modal(
    service.name,
    `<div class="connector-window"><div class="connector-intro">${mark(service)}<p>${e(service.description)}</p></div>${ctx.native ? '' : '<p class="notice">Open the desktop app to install this.</p>'}${service.parts.map((part) => connectorPart(service, part)).join('')}${calendarOffer(ctx, service)}${connectorIdeas(service)}</div>`,
  );
}

/** One webhook, by its record or by its place in the catalog. */
function openWebhook(ctx: IntegrationContext, id: string) {
  const service = only('events').find(({ parts }) =>
    parts.some((part) => part.record?.id === id || part.entry?.id === id),
  );
  const part = service?.parts[0];
  if (!service || !part) throw new Error('This webhook is no longer available.');
  ctx.modal(
    part.record?.name ?? part.entry?.name ?? service.name,
    `<div class="connector-window">${connectorPart(service, part)}${part.record ? '' : `<p class="small muted">${e(part.entry?.description)}</p>`}</div>`,
  );
}

const keyOf = (id: string) =>
  services(catalog, installed).find((service) =>
    service.parts.some((part) => part.record?.id === id),
  )?.key;

/** Shows the connector and tests it there. */
async function openAndTest(ctx: IntegrationContext, id: string) {
  const key = keyOf(id);
  const record = findRecord(id);
  if (!key || !record) return ctx.close();
  openConnector(ctx, key);
  if (record.kind === 'mcp') await runCheck(ctx, record);
}

async function once(key: string, work: () => Promise<void>): Promise<void> {
  if (pending.has(key)) return;
  pending.add(key);
  try {
    await work();
  } finally {
    pending.delete(key);
  }
}

async function createIntegration(
  ctx: IntegrationContext,
  provider: string,
  input: InstallInput = {},
): Promise<void> {
  const config = catalog.find((item) => item.id === provider);
  const custom = provider === 'custom';
  if (!custom && !config) throw new Error('This integration is no longer available.');
  const existing = !custom && installFor(provider);
  if (existing) return openAndTest(ctx, existing.id);
  offered = provider;
  const id = custom ? 'custom-' + crypto.randomUUID().slice(0, 12) : provider;
  const body: SourcePayload = {
    id,
    provider,
    name: custom ? input.name || '' : config?.name || provider,
    kind: config?.kind || 'mcp',
  };
  if (custom) {
    const url = new URL(input.url || '');
    if (url.protocol !== 'https:' || url.username || url.password)
      throw new Error('Enter an HTTPS endpoint without embedded credentials.');
    body.url = url.href;
  } else if (config?.url) body.url = config.url;
  if (input.token) body.token = input.token;
  const result = decodeInstall(await integrationRequest('POST', '/v1/integrations', body));
  delete body.token;
  await loadIntegrations(ctx);
  if (result.webhookSecret) showWebhookSetup(ctx, result.integration, result.webhookSecret);
  else await openAndTest(ctx, result.integration.id);
}

/** Closing the window stops waiting for the browser. */
async function signInTo(
  ctx: IntegrationContext,
  provider: string,
  own: { clientId?: string; clientSecret?: string } = {},
): Promise<void> {
  const entry = catalog.find((item) => item.id === provider);
  if (!entry) throw new Error('This integration is no longer available.');
  const run = String(++signing);
  ctx.modal(
    entry.name,
    `<div class="integration-detail" data-signing="${run}"><p>Finish signing in in your browser. This window continues by itself.</p><p class="muted small">${e(displayUrl(entry.url))}</p><div class="integration-detail-actions">${action('close', 'Cancel', { className: 'soft' })}</div></div>`,
  );
  const open = () => !!document.querySelector(`dialog[open] [data-signing="${run}"]`);
  try {
    const { record } = await linkService(
      integrationRequest,
      { provider, name: entry.name, url: entry.url },
      { kind: 'sign-in', ...own },
      { waiting() {}, cancelled: () => !open() },
    );
    forgetCheck(record.id);
    offered = provider;
    const stay = open();
    await loadIntegrations(ctx);
    if (stay) await openAndTest(ctx, record.id);
  } catch (error) {
    if (error instanceof Error && error.message === stopped) return;
    if (open()) openConnector(ctx, keyOfProvider(provider));
    throw error;
  }
}
const keyOfProvider = (provider: string) =>
  services(catalog, installed).find((service) =>
    service.parts.some((part) => part.entry?.id === provider),
  )?.key ?? provider;

/** Where to send events. The public address exists once the person is signed in to Maxelle. */
const hookAddress = ({ id, webhookUrl, webhookPath }: InstalledIntegration): string =>
  webhookUrl
    ? `<div class="hook-address"><strong>Payload URL</strong><code>${e(webhookUrl)}</code><p class="small muted">Events wait there for up to 3 days, sealed for this computer, and Maxelle picks them up when it runs.</p>${button('copy-address', 'Copy address', id, 'soft')}</div>`
    : `<div><strong>Route on this computer</strong><code>${e(webhookPath)}</code></div>`;

function showWebhookSetup(ctx: IntegrationContext, record: InstalledIntegration, secret: string) {
  ctx.modal(
    'Configure the webhook',
    `<div class="integration-detail">${steps(webhookSteps(record))}
    ${hookAddress(record)}
    ${field('Signing secret · shown once', controlInput({ type: 'password', attrs: { id: 'integration-once-secret', readonly: true, autocomplete: 'off' } }))}
    <div class="integration-detail-actions">${button('reveal-secret', 'Show secret')}${button('copy-secret', 'Copy secret')}${action('close', 'Done', { className: 'primary' })}</div></div>`,
  );
  const input = document.getElementById('integration-once-secret');
  if (input instanceof HTMLInputElement) {
    input.value = secret;
    input.closest('dialog')?.addEventListener(
      'close',
      () => {
        input.value = '';
      },
      { once: true },
    );
  }
}

/** What the "/" list in a conversation can offer. Reports names first, then each tool list. */
export async function chatTools(
  report: (list: ChatConnector[]) => void,
  /** Whose tools to read. The others are reported by name. */
  reads: (item: InstalledIntegration) => boolean = () => true,
): Promise<void> {
  const { integrations } = decodeCatalog(await integrationRequest('GET', '/v1/integrations'));
  const list = integrations
    .filter((item) => item.kind === 'mcp')
    .map((item) => ({
      id: item.id,
      record: item,
      name: item.name,
      cloud: item.cloud === 'on',
      tools: [] as ReadTool[],
      problem: '',
    }));
  report(list);
  await Promise.all(
    list.map(async (item) => {
      if (!reads(item.record)) return;
      try {
        item.tools = decodeTools(
          await integrationRequest('POST', apiPath(item.record, '/tools'), {}),
        );
      } catch {
        item.problem = 'Not reachable now. Check it in Integrations.';
      }
      report(list);
    }),
  );
}

async function showTools(ctx: IntegrationContext, r: InstalledIntegration) {
  const tools = decodeTools(await integrationRequest('POST', apiPath(r, '/tools'), {}));
  toolsById.set(r.id, tools);
  const rows = tools
    .map(
      (t, i) =>
        `<li><div><strong>${e(t.name)}</strong><small>${e(t.description || '')}</small></div>${action('integration-tool', 'Open', { id: r.id + ':' + i, className: 'soft', aria: 'Open ' + t.name })}</li>`,
    )
    .join('');
  ctx.modal(
    'Read tools',
    `<div class="integration-detail"><p class="muted small">${e(r.name)}</p>${rows ? '<ul class="integration-tools">' + rows + '</ul>' : '<p>No eligible read tools were returned.</p>'}<div class="integration-detail-actions">${button('open', 'Back', keyOf(r.id))}</div></div>`,
  );
}

function openTool(ctx: IntegrationContext, id: string) {
  const [recordId, index] = id.split(':');
  const tool = toolsById.get(recordId)?.[Number(index)];
  if (!tool || !findRecord(recordId)) throw new Error('Reload the tool list.');
  const parameters = describeParameters(tool.inputSchema);
  ctx.modal(
    tool.name,
    `<form id="integration-call" data-id="${e(id)}" class="stack">
    <p class="small muted">${e(tool.description || '')}</p>${parameters.list}
    ${field('Arguments (JSON)', `<textarea name="arguments" rows="5" required spellcheck="false">${e(parameters.template)}</textarea>`)}
    ${connect('Run read tool')}</form>`,
  );
}

function showResult(ctx: IntegrationContext, id: string, name: string, result: unknown) {
  const raw = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
  ctx.modal(
    name,
    `<div class="integration-detail"><div class="result-view" tabindex="0" role="region" aria-label="Result">${renderResult(result)}</div><pre class="integration-result" id="integration-raw" tabindex="0" hidden>${e(raw)}</pre><div class="integration-detail-actions">${action('integration-tool', 'Run again', { id, className: 'soft' })}${action('integration-raw', 'Show raw response', { className: 'text-button' })}${action('close', 'Done', { className: 'primary' })}</div></div>`,
  );
}

export async function integrationAction(
  actionName: string,
  id: string,
  ctx: IntegrationContext,
): Promise<void> {
  if (actionName === 'integration-reload') {
    checks.clear();
    inFlight.clear();
    return loadIntegrations(ctx);
  }
  if (actionName === 'integration-raw') {
    const raw = document.getElementById('integration-raw');
    const control = document.querySelector('[data-action="integration-raw"]');
    if (!raw || !control) return;
    raw.hidden = !raw.hidden;
    control.textContent = raw.hidden ? 'Show raw response' : 'Hide raw response';
    control.setAttribute('aria-label', control.textContent);
    return;
  }
  if (actionName === 'integration-copy-address') {
    await navigator.clipboard.writeText(findRecord(id)?.webhookUrl ?? '');
    ctx.notice('Address copied.');
    return;
  }
  if (actionName === 'integration-copy-secret' || actionName === 'integration-reveal-secret') {
    const input = document.getElementById('integration-once-secret');
    if (!(input instanceof HTMLInputElement)) return;
    if (actionName === 'integration-copy-secret') {
      try {
        await navigator.clipboard.writeText(input.value);
        ctx.notice('Signing secret copied.');
      } catch {
        input.type = 'text';
        input.focus();
        input.select();
        ctx.notice('Select and copy the signing secret.', undefined, 'info');
      }
    } else {
      input.type = input.type === 'password' ? 'text' : 'password';
      const control = input
        .closest('dialog')
        ?.querySelector('[data-action="integration-reveal-secret"]');
      if (control) {
        control.textContent = input.type === 'password' ? 'Show secret' : 'Hide secret';
        control.setAttribute('aria-label', control.textContent);
      }
    }
    return;
  }
  if (actionName === 'integration-tab') {
    tab = id === 'webhooks' ? 'webhooks' : 'connectors';
    ctx.render();
    return;
  }
  if (actionName === 'integration-event') {
    const state = ctx.getState();
    const item = deliveries(state, events).find((entry) => entry.id === id);
    if (!item) throw new Error('This delivery is no longer here.');
    const source = findRecord(item.sourceId)?.name ?? 'Removed webhook';
    return ctx.modal('Delivery', deliveryDialog(state, item, source, formatTime));
  }
  if (actionName === 'integration-hook') return openWebhook(ctx, id);
  if (actionName === 'integration-open') {
    offered = '';
    if (keyOfProvider('x') === id) await posting?.load();
    return openConnector(ctx, id);
  }
  requireReady(ctx);
  if (actionName === 'integration-custom') return openCustom(ctx);
  if (actionName === 'integration-install') {
    return once('install:' + id, () => createIntegration(ctx, id));
  }
  if (actionName === 'integration-sign-in') return once('install:' + id, () => signInTo(ctx, id));
  if (actionName === 'integration-tool') return openTool(ctx, id);
  const r = findRecord(id);
  if (!r) throw new Error('This integration is no longer installed.');
  if (actionName === 'integration-edit' && r.kind === 'mcp') {
    ctx.modal(
      'MCP settings',
      `<form class="stack" id="integration-update" data-id="${e(id)}">
      ${field('Name', controlInput({ name: 'name', value: r.name, attrs: { required: true, maxlength: 80 } }))}
      ${passwordField(false)}<p class="integration-field-help">Leave the field empty to keep the current token.</p>
      ${r.hasToken ? toggle({ name: 'clearToken', label: 'Remove stored token' }) : ''}
      ${controlButton({ type: 'submit', variant: 'primary', label: 'Save settings' })}</form>`,
    );
    return;
  }
  if (actionName === 'integration-tools') return once('tools:' + id, () => showTools(ctx, r));
  if (actionName === 'integration-test') {
    await runCheck(ctx, r);
    return;
  }
  if (actionName === 'integration-remove') {
    ctx.modal(
      'Remove integration',
      `<p>Remove ${e(r.name)} from this device?</p><div class="actions">${button('open', 'Cancel', keyOf(id))}${button('confirm-remove', 'Remove integration', id, 'primary')}</div>`,
    );
  }
  if (actionName === 'integration-confirm-remove') {
    return once('remove:' + id, async () => {
      confirmRemoval(await integrationRequest('DELETE', apiPath(r)));
      toolsById.delete(id);
      forgetCheck(id);
      ctx.close();
      await loadIntegrations(ctx);
      ctx.notice('Integration removed.');
    });
  }
}

export async function integrationSubmit(
  form: HTMLFormElement,
  ctx: IntegrationContext,
): Promise<void> {
  requireReady(ctx);
  const id = form.dataset.id || '';
  const data = new FormData(form);
  if (form.id === 'integration-install') {
    const token = String(data.get('token') || '').trim();
    clearTokenField(form);
    return once('install:' + id, () =>
      createIntegration(ctx, id, {
        name: String(data.get('name') || '').trim(),
        url: String(data.get('url') || '').trim(),
        token,
      }),
    );
  }
  if (form.id === 'integration-own-app') {
    const own = {
      clientId: String(data.get('clientId') || '').trim(),
      clientSecret: String(data.get('clientSecret') || '').trim(),
    };
    form.reset();
    return once('install:' + id, () => signInTo(ctx, id, own));
  }
  if (form.id === 'integration-update') {
    const r = findRecord(id);
    if (!r || r.kind !== 'mcp') throw new Error('Reload your integrations.');
    const body: SourcePayload = {
      id,
      provider: r.provider,
      kind: r.kind,
      name: String(data.get('name') || '').trim(),
      url: r.url,
    };
    const token = String(data.get('token') || '').trim();
    clearTokenField(form);
    if (token && data.has('clearToken')) throw new Error('Choose either a new token or removal.');
    if (token || data.has('clearToken')) body.token = token;
    return once('update:' + id, async () => {
      decodeInstall(await integrationRequest('POST', '/v1/integrations', body));
      delete body.token;
      toolsById.delete(id);
      forgetCheck(id);
      await loadIntegrations(ctx);
      await openAndTest(ctx, id);
    });
  }
  if (form.id === 'integration-call') {
    const [key, idx] = id.split(':');
    const r = findRecord(key);
    const tool = toolsById.get(key)?.[Number(idx)];
    if (!r || !tool?.readOnly) throw new Error('Reload the tool list.');
    let args: unknown;
    try {
      args = JSON.parse(String(data.get('arguments')));
    } catch {
      throw new Error('Enter a valid JSON object.');
    }
    if (!isObject(args)) throw new Error('Arguments must be a JSON object.');
    return once('call:' + id, async () => {
      const result = decodeResult(
        await integrationRequest('POST', apiPath(r, '/call'), { name: tool.name, arguments: args }),
      );
      showResult(ctx, id, tool.name, result);
    });
  }
}

function clearTokenField(form: HTMLFormElement): void {
  const input = form.elements.namedItem('token');
  if (input instanceof HTMLInputElement) input.value = '';
}

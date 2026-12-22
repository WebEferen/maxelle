import { integrationRequest, native } from '@maxelle/desktop-platform';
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
  services,
  tokenGuide,
  webhookSteps,
  type Check,
  type Part,
  type Service,
} from './integration-catalog.js';
import { describeParameters, renderResult } from './integration-results.js';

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
    name: 'GitHub',
    kind: 'mcp',
    url: 'https://api.githubcopilot.com/mcp/',
    description: 'Read repository information and approved tools.',
    requiresToken: true,
  },
  {
    id: 'github-webhook',
    name: 'GitHub webhooks',
    kind: 'github-webhook',
    url: '',
    description: 'Receive repository events.',
    requiresToken: false,
  },
  {
    id: 'jira',
    name: 'Jira MCP',
    kind: 'mcp',
    url: 'https://mcp.atlassian.com/v2/mcp',
    description: 'Search and read Jira work items through the Atlassian MCP server.',
    requiresToken: true,
  },
  {
    id: 'linear',
    name: 'Linear MCP',
    kind: 'mcp',
    url: 'https://mcp.linear.app/mcp/readonly',
    description: 'Read Linear issues and projects through the read-only Linear endpoint.',
    requiresToken: true,
  },
  {
    id: 'microsoft-learn',
    name: 'Microsoft Learn',
    kind: 'mcp',
    url: 'https://learn.microsoft.com/api/mcp',
    description: 'Search and read Microsoft technical documentation.',
    requiresToken: false,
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
const toolsById = new Map<string, ReadTool[]>();
const checks = new Map<string, Check>();
const inFlight = new Map<string, Promise<Check>>();

const button = (cmd: string, label: string, id = '', css = 'soft', disabled = false) =>
  action('integration-' + cmd, label, { id, className: css, disabled });
const apiPath = (record: InstalledIntegration, suffix = '') =>
  '/v1/integrations/' + encodeURIComponent(record.id) + suffix;
const installFor = (provider: string) => installed.find((item) => item.provider === provider);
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
  const attempt: Promise<Check> = integrationRequest('POST', apiPath(record, '/test'), {})
    .then(decodeCheck)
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
    if (part.record?.kind === 'mcp' && !needsToken(part) && !checks.has(part.record.id))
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

const roleName = { tools: 'Tools', events: 'Events' } as const;

function partRow(service: Service, part: Part) {
  const record = part.record;
  const subject = service.name + ' ' + roleName[part.role].toLowerCase();
  const act = (cmd: string, label: string, id: string, css = 'soft') =>
    action('integration-' + cmd, label, {
      id,
      className: css,
      aria: label + ' ' + subject,
      disabled: status !== 'ready',
    });
  const state = partStatus(part, record && checks.get(record.id), events, formatTime);
  const actions = !record
    ? act('install', 'Connect', part.entry?.id ?? '')
    : (needsToken(part)
        ? act('token', 'Add token', record.id, 'primary')
        : part.role === 'tools'
          ? act('check', 'Test', record.id)
          : '') + act('detail', 'Manage', record.id, 'text-button');
  return `<li class="service-part" data-tone="${state.tone}"><div class="service-state"><strong>${roleName[part.role]}</strong><span class="service-status"><i aria-hidden="true"></i>${e(state.label)}</span>${state.detail ? `<small>${e(state.detail)}</small>` : ''}</div><div class="service-actions">${actions}</div></li>`;
}

function serviceCard(service: Service) {
  const glyph =
    service.key === 'github'
      ? 'github'
      : service.key === 'microsoft-learn'
        ? 'learn'
        : service.parts[0].role === 'tools'
          ? 'mcp'
          : 'webhook';
  return `<li class="service" data-motion="service:${e(service.key)}"><div class="service-head"><span class="integration-mark" aria-hidden="true">${icon(glyph)}</span><div class="integration-copy"><h3>${e(service.name)}</h3><p>${e(service.description)}</p></div></div><ul class="service-parts">${service.parts.map((part) => partRow(service, part)).join('')}</ul></li>`;
}

function serviceSection(title: string, list: Service[]) {
  return list.length
    ? `<section class="integration-section"><div class="integration-section-head"><h2>${title}</h2></div><ul class="integration-catalog">${list.map(serviceCard).join('')}</ul></section>`
    : '';
}

function inboxView() {
  if (inboxProblem) return '<p class="integration-empty">The event inbox could not be loaded.</p>';
  if (!events.length)
    return '<p class="integration-empty">Incoming webhook deliveries will appear here.</p>';
  return `<ul class="list">${events.map((item) => `<li class="row integration-row" tabindex="-1" data-delivery-id="${e(item.id)}" data-motion="delivery:${e(item.id)}">${icon('bell')}<div class="row-body"><strong>${e(item.summary || item.type)}</strong><small>${e([item.repository, formatTime(item.receivedAt)].filter(Boolean).join(' · '))}</small></div></li>`).join('')}</ul>`;
}

export function integrationView() {
  const alerts =
    status === 'preview'
      ? '<p class="notice">Open the desktop app to install integrations and receive events.</p>'
      : status === 'failed'
        ? `<div class="notice" role="alert">${e(problem)} ${button('reload', 'Retry')}</div>`
        : status === 'loading'
          ? '<p class="integration-loading" role="status">Loading integrations…</p>'
          : '';
  const list = services(catalog, installed);
  const connected = (service: Service) => service.parts.some((part) => part.record);
  return `<section class="page integrations-page">${titleBlock('Integrations', '', button('custom', 'Add custom MCP', '', 'soft integration-custom', status !== 'ready'))}
    <p class="integration-intro">Choose what your team can read and which events reach your inbox.</p>${alerts}
    ${serviceSection('Your integrations', list.filter(connected))}
    ${
      serviceSection(
        'Catalog',
        list.filter((service) => !connected(service)),
      ) || (list.length ? '' : '<p class="integration-empty">No integrations are available.</p>')
    }
    ${
      status === 'ready'
        ? `<section class="integration-section" id="event-inbox" tabindex="-1"><div class="integration-section-head"><h2>Event inbox</h2>${button('reload', 'Refresh', '', 'integration-refresh')}</div>${inboxView()}</section>`
        : ''
    }
  </section>`;
}

function requireReady(ctx: IntegrationContext) {
  if (!ctx.native || status !== 'ready')
    throw new Error('Open an available desktop integrations service to continue.');
}

function passwordField(required: boolean, guide = tokenGuide('')) {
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

const steps = (list: string[]) =>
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

/** The one dialog for a token: first connection, or again after a restart. */
function openToken(
  ctx: IntegrationContext,
  entry: ConnectorCatalogEntry,
  record?: InstalledIntegration,
) {
  const name = entry.name.replace(/ MCP$/, '');
  const guide = tokenGuide(entry.id, entry.tokenHelp);
  ctx.modal(
    record ? `Add your ${name} token again` : 'Connect ' + name,
    `<form class="stack" id="integration-${record ? 'update' : 'install'}" data-id="${e(record?.id ?? entry.id)}">${record ? `<input type="hidden" name="name" value="${e(record.name)}">` : ''}${steps(guide.steps)}${passwordField(true, guide)}<p class="integration-field-help">The token is kept in memory on this device and cleared when Maxelle restarts.</p>${connect('Connect')}</form>`,
  );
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
  if (existing) {
    showDetails(ctx, existing);
    return;
  }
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
  else {
    ctx.close();
    await reportCheck(ctx, result.integration);
  }
}

async function reportCheck(ctx: IntegrationContext, record: InstalledIntegration) {
  const result = await runCheck(ctx, record);
  if (result.state !== 'checking')
    ctx.notice(
      result.state === 'ok'
        ? record.name + ' connected.'
        : record.name + ' failed. ' + result.detail,
    );
}

function showWebhookSetup(ctx: IntegrationContext, record: InstalledIntegration, secret: string) {
  ctx.modal(
    'Configure the webhook',
    `<div class="integration-detail">${steps(webhookSteps(record.kind, record.webhookPath ?? ''))}
    <div><strong>Payload route</strong><code>${e(record.webhookPath)}</code></div>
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

function showDetails(ctx: IntegrationContext, r: InstalledIntegration) {
  const mcp = r.kind === 'mcp';
  ctx.modal(
    r.name,
    `<div class="integration-detail">
    <div><strong>${mcp ? 'MCP endpoint' : 'Webhook route'}</strong><code>${e(mcp ? displayUrl(r.url) : r.webhookPath)}</code></div>
    <p class="small muted">${mcp ? (r.hasToken ? 'Access token configured.' : 'No access token configured.') : 'Forward a public HTTPS endpoint to this route to receive signed deliveries. Select your event types at the source.'}</p>
    <div class="integration-detail-actions">${mcp ? button('tools', 'Browse read tools', r.id, 'primary') + button('test', 'Check connection', r.id) + button('edit', 'Edit settings', r.id) : ''}${button('remove', 'Remove', r.id)}</div></div>`,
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
    `<div class="integration-detail"><p class="muted small">${e(r.name)}</p>${rows ? '<ul class="integration-tools">' + rows + '</ul>' : '<p>No eligible read tools were returned.</p>'}</div>`,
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
        ctx.notice('Select and copy the signing secret.');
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
  requireReady(ctx);
  if (actionName === 'integration-custom') return openCustom(ctx);
  if (actionName === 'integration-install') {
    const config = catalog.find((entry) => entry.id === id);
    if (!config) throw new Error('Reload the catalog.');
    if (config.requiresToken) return openToken(ctx, config);
    return once('install:' + id, () => createIntegration(ctx, id));
  }
  if (actionName === 'integration-tool') return openTool(ctx, id);
  const r = findRecord(id);
  if (!r) throw new Error('This integration is no longer installed.');
  if (actionName === 'integration-detail') return showDetails(ctx, r);
  if (actionName === 'integration-token') {
    const config = catalog.find((entry) => entry.id === r.provider);
    if (!config) throw new Error('Reload the catalog.');
    return openToken(ctx, config, r);
  }
  if (actionName === 'integration-check') return once('test:' + id, () => reportCheck(ctx, r));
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
    const outcome = await runCheck(ctx, r);
    if (outcome.state === 'checking') return;
    ctx.modal(
      'Connection check',
      `<div class="integration-detail"><strong>${outcome.state === 'ok' ? 'Connected' : 'Could not connect'}</strong><p>${e(outcome.detail)}</p></div>`,
    );
  }
  if (actionName === 'integration-remove') {
    ctx.modal(
      'Remove integration',
      `<p>Remove ${e(r.name)} from this device?</p><div class="actions">${action('close', 'Cancel')}${button('confirm-remove', 'Remove integration', id, 'primary')}</div>`,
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
      ctx.close();
      await loadIntegrations(ctx);
      const saved = findRecord(id);
      if (token && saved) await reportCheck(ctx, saved);
      else ctx.notice('Integration settings saved.');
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

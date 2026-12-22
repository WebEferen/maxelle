import {
  applyIssueInbox,
  configureIssueRule,
  disableIssueRule,
  evidenceForTask,
  isGitHubWebhook,
  issueRule,
} from '@maxelle/core/rules';
import type { ReceivedEvent, RuleSource } from '@maxelle/core/rules';
import type { Workspace } from '@maxelle/core';
import type { IntegrationContext } from './types.js';
import { integrationRequest } from '@maxelle/desktop-platform';
import { action, escapeText, selectField } from '@maxelle/design-system';

let pollInProgress = false;
let serviceUnavailable = false;

export function automationCard(state: Workspace, native: boolean) {
  const rule = issueRule(state);
  const owner = state.agents.find((a) => a.id === rule?.agentId);
  const found = rule?.enabled;
  return (
    '<section class="card stack"><h2>Agent automation</h2><strong>New GitHub issues</strong>' +
    '<p class="small muted">While the desktop app is open, a newly opened issue from your selected webhook adds a local review task for your agent.</p>' +
    (found
      ? '<p>' +
        escapeText(rule.sourceName) +
        ' → ' +
        escapeText(owner?.name || 'Assigned agent') +
        '</p>'
      : '<p class="small muted">Rule is off.</p>') +
    (found && serviceUnavailable
      ? '<p class="small muted">The local event service is unavailable. Maxelle will check again.</p>'
      : '') +
    (native
      ? '<div class="actions">' +
        action('rule-configure', found ? 'Edit rule' : 'Configure') +
        (found ? action('rule-disable', 'Disable') : '') +
        '</div>'
      : '<p class="small muted">Open the desktop app to configure a live webhook rule.</p>') +
    '</section>'
  );
}

export function evidencePanel(state: Workspace, taskId: string) {
  const evidence = evidenceForTask(state, taskId);
  if (!evidence) return '';
  return (
    '<div class="stack"><p class="small muted">Created from GitHub · ' +
    escapeText(evidence.summary || evidence.repository) +
    ' · ' +
    escapeText(new Date(evidence.receivedAt).toLocaleString('en-US')) +
    '</p>' +
    action('rule-evidence', 'View source in event inbox', {
      id: taskId,
      className: 'text-button',
    }) +
    '</div>'
  );
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function webhookSource(raw: unknown): raw is RuleSource {
  return (
    object(raw) &&
    typeof raw.id === 'string' &&
    typeof raw.name === 'string' &&
    typeof raw.kind === 'string' &&
    typeof raw.provider === 'string'
  );
}

function receivedEvent(raw: unknown): raw is ReceivedEvent {
  return (
    object(raw) &&
    ['id', 'sourceId', 'receivedAt', 'summary', 'type', 'repository', 'action', 'deliveryId'].every(
      (key) => typeof raw[key] === 'string',
    )
  );
}

async function sources(): Promise<RuleSource[]> {
  const result: unknown = await integrationRequest('GET', '/v1/integrations');
  if (!object(result) || !Array.isArray(result.integrations))
    throw new Error('Invalid integrations response.');
  return result.integrations.filter(webhookSource).filter(isGitHubWebhook);
}

async function inbox(): Promise<ReceivedEvent[]> {
  const result: unknown = await integrationRequest('GET', '/v1/inbox');
  if (!object(result) || !Array.isArray(result.events)) throw new Error('Invalid inbox response.');
  return result.events.filter(receivedEvent);
}
async function editRule(ctx: IntegrationContext) {
  ctx.modal('New GitHub issues', '<p id="issue-rule-loading">Loading installed webhooks…</p>');
  let installed: RuleSource[];
  try {
    installed = await sources();
  } catch {
    if (document.getElementById('issue-rule-loading') && document.querySelector('dialog[open]'))
      ctx.modal(
        'New GitHub issues',
        '<p>Could not reach the local integrations service.</p>' +
          action('rule-configure', 'Retry'),
      );
    return;
  }
  if (!document.getElementById('issue-rule-loading') || !document.querySelector('dialog[open]'))
    return;
  if (!installed.length) {
    ctx.modal(
      'New GitHub issues',
      '<p>Install a GitHub webhook and subscribe it to Issues events in your repository.</p>' +
        action('go', 'Open Integrations', { id: 'integrations', className: 'primary' }),
    );
    return;
  }
  const state = ctx.getState();
  const rule = issueRule(state);
  const content =
    '<form id="issue-rule-form" class="stack">' +
    selectField('Signed webhook', {
      name: 'sourceId',
      attrs: { required: true },
      options: installed,
      value: rule?.sourceId || installed[0].id,
    }) +
    selectField('Assign tasks to', {
      name: 'agentId',
      attrs: { required: true },
      options: state.agents,
      value: rule?.agentId || state.agents[0].id,
    }) +
    '<p class="small muted">New issues create one task each. Changing the source or owner starts a new interval. Earlier tasks keep their owner.</p>' +
    '<div class="actions"><button type="submit" class="primary">' +
    (rule?.enabled ? 'Save rule' : 'Enable rule') +
    '</button></div></form>';
  ctx.modal('New GitHub issues', content);
}

export async function saveIssueRule(form: HTMLFormElement, ctx: IntegrationContext) {
  if (!ctx.native) throw new Error('Open the desktop app to configure this rule.');
  const [installed, events] = await Promise.all([sources(), inbox()]);
  const data = new FormData(form);
  const sourceId = data.get('sourceId'),
    agentId = data.get('agentId');
  if (typeof sourceId !== 'string' || typeof agentId !== 'string')
    throw new Error('Choose a webhook and an agent.');
  const config = { sourceId, agentId };
  const activated = new Date();
  await ctx.commit((s) => configureIssueRule(s, config, installed, activated, events));
  serviceUnavailable = false;
  ctx.close();
  ctx.render();
  ctx.notice('Agent rule enabled.');
}

export async function ruleAction(name: string, id: string, ctx: IntegrationContext) {
  if (name === 'rule-configure' && ctx.native) return editRule(ctx);
  if (name === 'rule-disable') {
    await ctx.commit(disableIssueRule);
    ctx.render();
    ctx.notice('Agent rule disabled.');
    return;
  }
  if (name === 'rule-evidence') {
    const evidence = evidenceForTask(ctx.getState(), id);
    if (!evidence) return;
    await ctx.go('integrations');
    const rows = document.querySelectorAll<HTMLElement>('[data-delivery-id]');
    const row = Array.from(rows).find(
      (el) => el.dataset.deliveryId === evidence.sourceId + ':' + evidence.deliveryId,
    );
    const target = row || document.getElementById('event-inbox');
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'center' });
    }
    if (!row)
      ctx.notice(
        'This delivery is no longer in the live inbox. Its source summary is saved with the task.',
      );
  }
}

export async function pollIssueRule(ctx: IntegrationContext) {
  if (!ctx.native || pollInProgress || !issueRule(ctx.getState())?.enabled) return;
  pollInProgress = true;
  try {
    let events: ReceivedEvent[], installed: RuleSource[];
    try {
      [events, installed] = await Promise.all([inbox(), sources()]);
      serviceUnavailable = false;
    } catch {
      serviceUnavailable = true;
      return;
    }
    let created = 0;
    await ctx.commit((s) => {
      const next = applyIssueInbox(s, events, installed);
      created = next.tasks.length - s.tasks.length;
      return next;
    });
    if (created) {
      ctx.refreshPlanner();
      ctx.notice(
        created === 1
          ? 'Your agent added a task from a new GitHub issue.'
          : 'Your agent added ' + created + ' tasks from new GitHub issues.',
      );
    }
  } finally {
    pollInProgress = false;
  }
}

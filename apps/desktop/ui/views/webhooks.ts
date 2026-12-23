import type { Workspace } from '@maxelle/core';
import { issueRule } from '@maxelle/core/rules';
import { action, escapeText as e, icon } from '@maxelle/design-system';
import type { InboxEvent, InstalledIntegration } from '@maxelle/integrations/contracts';
import type { Part, PartStatus } from '../integration-catalog.js';
import { face, findAgent } from './shared.js';

export interface WebhookPart {
  part: Part;
  state: PartStatus;
}
export interface Delivery extends InboxEvent {
  /** False when only the record kept with the task is left. */
  live: boolean;
}

const countOf = (count: number) => `${count} ${count === 1 ? 'delivery' : 'deliveries'}`;
const idOf = (item: { sourceId: string; deliveryId: string }) =>
  item.sourceId + ':' + item.deliveryId;

/** The inbox, then what already left it but became a task. Newest first. */
export function deliveries(state: Workspace, events: readonly InboxEvent[]): Delivery[] {
  const live = new Set(events.map(idOf));
  return [
    ...events.map((event) => ({ ...event, live: true })),
    ...(state.issueAutomation?.receipts ?? [])
      .filter((receipt) => !live.has(idOf(receipt)))
      .map(({ taskId: _, ...receipt }) => ({ ...receipt, id: idOf(receipt), live: false })),
  ].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
}

/** What came of a delivery, from the record saved together with the task. */
export function outcomeOf(state: Workspace, item: Pick<Delivery, 'sourceId' | 'deliveryId'>) {
  const receipt = state.issueAutomation?.receipts.find((entry) => idOf(entry) === idOf(item));
  if (!receipt) return { label: 'Received, nothing to do' };
  const task = state.tasks.find((entry) => entry.id === receipt.taskId);
  const agent = findAgent(state, task?.agentId ?? '');
  return {
    label: task ? (agent ? `Task for ${agent.name}` : 'Task created') : 'Task deleted since',
    agent,
    task,
  };
}

const ruleFor = (state: Workspace, record: InstalledIntegration) => {
  const rule = issueRule(state);
  return rule?.enabled && rule.sourceId === record.id ? rule : undefined;
};

function webhookRow(state: Workspace, { part, state: status }: WebhookPart, items: Delivery[]) {
  const record = part.record!;
  const agent = findAgent(state, ruleFor(state, record)?.agentId ?? '');
  const count = items.filter((item) => item.sourceId === record.id).length;
  const github = record.kind === 'github-webhook';
  const about = agent
    ? `New issues become tasks for ${agent.name}`
    : github
      ? 'No agent assigned'
      : 'Keeps events in the inbox';
  return `<li class="hook-row" data-tone="${status.tone}"><button type="button" class="hook-open" data-action="integration-hook" data-id="${e(record.id)}" aria-haspopup="dialog">${agent ? face(agent) : `<span class="studio-face hook-mark" aria-hidden="true">${icon('webhook')}</span>`}<span class="hook-copy"><strong>${e(record.name)}</strong><span>${e(about)}</span><span class="connector-state"><i aria-hidden="true"></i>${e([status.label, status.detail, count ? countOf(count) : ''].filter(Boolean).join(' · '))}</span></span></button>${github ? action('rule-configure', agent ? 'Change' : 'Assign an agent', { className: 'soft', aria: `${agent ? 'Change the agent of' : 'Assign an agent to'} ${record.name}` }) : ''}</li>`;
}

function inbox(
  state: Workspace,
  items: Delivery[],
  time: (iso: string) => string,
  failed: boolean,
): string {
  const problem = failed
    ? '<p class="integration-empty" role="alert">The event inbox could not be loaded.</p>'
    : '';
  if (!items.length)
    return problem || '<p class="integration-empty">Incoming deliveries will appear here.</p>';
  return (
    problem +
    `<ul class="hook-list">${items
      .map((item) => {
        const { label, agent } = outcomeOf(state, item);
        return `<li data-motion="delivery:${e(item.id)}"><button type="button" class="hook-event" data-action="integration-event" data-id="${e(item.id)}" data-delivery-id="${e(idOf(item))}" aria-haspopup="dialog"><span class="hook-copy"><strong>${e(item.summary || item.type)}</strong><span>${e([item.repository, time(item.receivedAt)].filter(Boolean).join(' · '))}</span></span><span class="hook-outcome">${agent ? face(agent) : ''}${e(label)}</span></button></li>`;
      })
      .join('')}</ul>`
  );
}

export function webhooksView(
  state: Workspace,
  hooks: readonly WebhookPart[],
  events: readonly InboxEvent[],
  { time, failed = false }: { time: (iso: string) => string; failed?: boolean },
): string {
  const items = deliveries(state, events);
  const active = hooks.filter(({ part }) => part.record);
  const offered = hooks.filter(({ part }) => !part.record && part.entry);
  return (
    '<section class="integration-section"><div class="integration-section-head"><h2>Active webhooks</h2></div>' +
    (active.length
      ? `<ul class="hook-list">${active.map((hook) => webhookRow(state, hook, items)).join('')}</ul>`
      : '<p class="integration-empty">No webhooks yet. Add one to let other services tell your agents what changed.</p>') +
    (offered.length
      ? `<div class="integration-detail-actions hook-add">${offered.map(({ part }) => action('integration-hook', 'Add ' + part.entry!.name, { id: part.entry!.id, className: 'soft' })).join('')}</div>`
      : '') +
    '</section>' +
    `<section class="integration-section" id="event-inbox" tabindex="-1"><div class="integration-section-head"><h2>Event inbox</h2>${action('integration-reload', 'Refresh', { className: 'integration-refresh' })}</div>${inbox(state, items, time, failed)}</section>`
  );
}

/** Everything that is known about one delivery, and what came of it. */
export function deliveryDialog(
  state: Workspace,
  item: Delivery,
  source: string,
  time: (iso: string) => string,
): string {
  const { label, task } = outcomeOf(state, item);
  const rows = [
    ['Webhook', source],
    ['Event', [item.type, item.action].filter(Boolean).join(', ')],
    ['Repository', item.repository],
    ['Received', time(item.receivedAt)],
    ['Signature', 'Checked on arrival'],
    ['Delivery ID', item.deliveryId],
    ['What came of it', label],
    ['Task', task ? task.title + (task.done ? ' (done)' : '') : ''],
  ].filter(([, value]) => value);
  return (
    `<div class="integration-detail"><p>${e(item.summary || item.type)}</p><dl class="result-fields">${rows.map(([name, value]) => `<div><dt>${name}</dt><dd>${e(value)}</dd></div>`).join('')}</dl>` +
    (item.live
      ? ''
      : '<p class="small muted">This one already left the inbox. The record was saved with the task.</p>') +
    `<div class="integration-detail-actions">${task ? action('go', 'Open tasks', { id: 'tasks', className: 'soft' }) : ''}${action('close', 'Done', { className: 'primary' })}</div></div>`
  );
}

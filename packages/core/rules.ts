import type {
  Workspace,
  IssueRule,
  RuleSource,
  ReceivedEvent,
  IssueRuleConfig,
  TaskEvidence,
} from './types.js';
export type {
  IssueRule,
  RuleSource,
  ReceivedEvent,
  IssueRuleConfig,
  TaskEvidence,
} from './types.js';
import { addTask } from './index.js';

// A single, explicit device rule. Both the new task and its delivery receipt
// live in the same versioned workspace transaction.
export function issueRule(state: Workspace): IssueRule | null {
  return state.issueAutomation?.rule ?? null;
}

export function evidenceForTask(state: Workspace, taskId: string): TaskEvidence | null {
  return state.issueAutomation?.receipts.find((r) => r.taskId === taskId) ?? null;
}

export function isGitHubWebhook(source: RuleSource | null | undefined): boolean {
  return source?.provider === 'github-webhook' && source.kind === 'github-webhook';
}

function sameOwner(rule: IssueRule | null, config: IssueRuleConfig): boolean {
  return rule?.agentId === config.agentId && rule?.sourceId === config.sourceId;
}

export function configureIssueRule(
  state: Workspace,
  config: IssueRuleConfig,
  sources: RuleSource[],
  now: Date | string = new Date(),
  baseline: ReceivedEvent[] = [],
): Workspace {
  const agent = state.agents.find((a) => a.id === config.agentId);
  const source = sources.find((s) => s.id === config.sourceId && isGitHubWebhook(s));
  if (!agent || !source)
    throw new Error('Choose an installed GitHub webhook and an existing agent.');
  const previous = issueRule(state);
  if (previous?.enabled && sameOwner(previous, config)) return state;
  const since = (now instanceof Date ? now : new Date(now)).toISOString();
  // The receiver timestamps to milliseconds. Snapshot just the identifiers
  // already received in this millisecond to distinguish equal-time arrivals.
  const atActivation = baseline
    .filter((event) => event.sourceId === source.id && event.receivedAt === since)
    .map((event) => event.deliveryId);
  const rule = {
    enabled: true,
    sourceId: source.id,
    sourceName: source.name,
    agentId: agent.id,
    since,
    atActivation,
  };
  return { ...state, issueAutomation: { rule, receipts: state.issueAutomation?.receipts ?? [] } };
}

export function disableIssueRule(state: Workspace): Workspace {
  const rule = issueRule(state);
  if (!rule?.enabled) return state;
  return {
    ...state,
    issueAutomation: {
      receipts: state.issueAutomation?.receipts ?? [],
      rule: { ...rule, enabled: false },
    },
  };
}

export function applyIssueInbox(
  state: Workspace,
  events: ReceivedEvent[],
  sources: RuleSource[],
): Workspace {
  const rule = issueRule(state);
  if (!rule?.enabled || !sources.some((s) => s.id === rule.sourceId && isGitHubWebhook(s)))
    return state;
  if (!state.agents.some((a) => a.id === rule.agentId)) return state;
  const previous = state.issueAutomation?.receipts ?? [];
  const seen = new Set(
    previous.filter((r) => r.sourceId === rule.sourceId).map((r) => r.deliveryId),
  );
  const receipts: TaskEvidence[] = [];
  let next = state;
  const chronological = events
    .filter(
      (event) =>
        event.sourceId === rule.sourceId &&
        event.type === 'issues' &&
        event.action === 'opened' &&
        typeof event.deliveryId === 'string' &&
        /^[\w.-]{1,100}$/.test(event.deliveryId) &&
        typeof event.receivedAt === 'string' &&
        Number.isFinite(Date.parse(event.receivedAt)) &&
        (event.receivedAt > rule.since ||
          (event.receivedAt === rule.since && !rule.atActivation.includes(event.deliveryId))),
    )
    .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  for (const event of chronological) {
    if (seen.has(event.deliveryId)) continue;
    const repository = String(event.repository || '').slice(0, 180);
    const summary = String(event.summary || '').slice(0, 320);
    const issue = summary.match(/(?:^| · )(#\d+)$/)?.[1];
    const title = ['Review', repository || 'GitHub', 'issue', issue].filter(Boolean).join(' ');
    next = addTask(next, { title, agentId: rule.agentId });
    const task = next.tasks.at(-1);
    if (!task) throw new Error('The issue task could not be created.');
    receipts.push({
      taskId: task.id,
      sourceId: rule.sourceId,
      deliveryId: event.deliveryId,
      receivedAt: event.receivedAt,
      repository,
      summary,
      type: 'issues',
      action: 'opened',
    });
    seen.add(event.deliveryId);
  }
  return receipts.length
    ? { ...next, issueAutomation: { rule, receipts: [...previous, ...receipts] } }
    : state;
}

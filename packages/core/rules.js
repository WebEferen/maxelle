import { addTask } from './index.js'

// A single, explicit device rule. Both the new task and its delivery receipt
// live in the same versioned workspace transaction.
export function issueRule(state) {
  return state.issueAutomation?.rule ?? null
}

export function evidenceForTask(state, taskId) {
  return state.issueAutomation?.receipts.find(r => r.taskId === taskId) ?? null
}

export function isGitHubWebhook(source) {
  return source?.provider === 'github-webhook' && source.kind === 'github-webhook'
}

function sameOwner(rule, config) {
  return rule?.agentId === config.agentId && rule?.sourceId === config.sourceId
}

export function configureIssueRule(state, config, sources, now = new Date(), baseline = []) {
  const agent = state.agents.find(a => a.id === config.agentId)
  const source = sources.find(s => s.id === config.sourceId && isGitHubWebhook(s))
  if (!agent || !source) throw new Error('Choose an installed GitHub webhook and an existing agent.')
  const previous = issueRule(state)
  if (previous?.enabled && sameOwner(previous, config)) return state
  const since = new Date(now).toISOString()
  // The receiver timestamps to milliseconds. Snapshot just the identifiers
  // already received in this millisecond to distinguish equal-time arrivals.
  const atActivation = baseline.filter(event => event.sourceId === source.id && event.receivedAt === since)
    .map(event => event.deliveryId)
  const rule = { enabled: true, sourceId: source.id, sourceName: source.name, agentId: agent.id, since, atActivation }
  return { ...state, issueAutomation: { rule, receipts: state.issueAutomation?.receipts ?? [] } }
}

export function disableIssueRule(state) {
  const rule = issueRule(state)
  if (!rule?.enabled) return state
  return { ...state, issueAutomation: { ...state.issueAutomation, rule: { ...rule, enabled:false } } }
}

export function applyIssueInbox(state, events, sources) {
  const rule = issueRule(state)
  if (!rule?.enabled || !sources.some(s => s.id === rule.sourceId && isGitHubWebhook(s))) return state
  if (!state.agents.some(a => a.id === rule.agentId)) return state
  const previous = state.issueAutomation.receipts
  const seen = new Set(previous.filter(r => r.sourceId === rule.sourceId).map(r => r.deliveryId))
  const receipts = []
  let next = state
  const chronological = events.filter(event =>
    event.sourceId === rule.sourceId && event.type === 'issues' && event.action === 'opened' &&
    typeof event.deliveryId === 'string' && /^[\w.-]{1,100}$/.test(event.deliveryId) &&
    typeof event.receivedAt === 'string' && Number.isFinite(Date.parse(event.receivedAt)) &&
    (event.receivedAt > rule.since || (event.receivedAt === rule.since && !rule.atActivation.includes(event.deliveryId)))
  ).sort((a,b) => a.receivedAt.localeCompare(b.receivedAt))
  for (const event of chronological) {
    if (seen.has(event.deliveryId)) continue
    const repository = String(event.repository || '').slice(0,180)
    const summary = String(event.summary || '').slice(0,320)
    const issue = summary.match(/(?:^| · )(#\d+)$/)?.[1]
    const title = ['Review', repository || 'GitHub', 'issue', issue].filter(Boolean).join(' ')
    next = addTask(next, { title, agentId: rule.agentId })
    const task = next.tasks[next.tasks.length - 1]
    receipts.push({ taskId: task.id, sourceId:rule.sourceId, deliveryId:event.deliveryId,
      receivedAt:event.receivedAt, repository, summary, type:'issues', action:'opened' })
    seen.add(event.deliveryId)
  }
  return receipts.length ? { ...next, issueAutomation: {rule, receipts:[...previous, ...receipts]} } : state
}

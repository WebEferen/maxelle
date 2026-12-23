import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace } from '@maxelle/core';
import { applyIssueInbox, configureIssueRule } from '@maxelle/core/rules';
import type { InstalledIntegration } from '@maxelle/integrations/contracts';
import { deliveries, deliveryDialog, outcomeOf, webhooksView } from './views/webhooks.js';

const record: InstalledIntegration = {
  id: 'hook',
  name: 'GitHub webhooks',
  kind: 'github-webhook',
  provider: 'github-webhook',
  url: '',
  hasToken: false,
  webhookPath: '/hooks/hook',
};
const event = (deliveryId: string, action: string, minute: string) => ({
  id: 'hook:' + deliveryId,
  sourceId: 'hook',
  deliveryId,
  receivedAt: `2026-12-23T10:${minute}:00.000Z`,
  type: 'issues',
  action,
  repository: 'sam/<b>site',
  summary: `issues ${action} · #${minute}`,
});
const opened = event('one', 'opened', '05');
const closed = event('two', 'closed', '07');
const at = new Date('2026-12-23T10:00:00.000Z');
const state = applyIssueInbox(
  configureIssueRule(createWorkspace(), { sourceId: 'hook', agentId: 'mira' }, [record], at),
  [opened, closed],
  [record],
);
const time = (iso: string) => iso.slice(11, 16);
const status = { tone: 'ok' as const, label: 'Receiving events', detail: '' };
const show = (events = [closed, opened]) =>
  webhooksView(state, [{ part: { role: 'events', record }, state: status }], events, { time });

test('every delivery says what came of it', () => {
  assert.equal(outcomeOf(state, opened).label, 'Task for Mira');
  assert.equal(outcomeOf(state, closed).label, 'Received, nothing to do');
  assert.equal(outcomeOf({ ...state, tasks: [] }, opened).label, 'Task deleted since');
});

test('a delivery that left the inbox stays when it became a task', () => {
  assert.deepEqual(
    deliveries(state, [closed]).map((item) => [item.deliveryId, item.live]),
    [
      ['two', true],
      ['one', false],
    ],
  );
  assert.equal(deliveries(state, [closed, opened]).length, 2);
  const [, old] = deliveries(state, [closed]);
  assert.match(deliveryDialog(state, old, 'GitHub', time), /already left the inbox/);
});

test('the page names the agent, counts deliveries and escapes what came from outside', () => {
  const html = show();
  assert.match(html, /New issues become tasks for Mira/);
  assert.match(html, /2 deliveries/);
  assert.match(html, /sam\/&lt;b&gt;site/);
  assert.doesNotMatch(html, /<b>site/);
});

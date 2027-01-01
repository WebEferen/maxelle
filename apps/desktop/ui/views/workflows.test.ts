import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '@maxelle/core';
import { workflowSection } from './workflows.js';

const mac = { id: 'mac', name: 'Studio <Mac>' };
const event: core.WorkflowEvent = { key: 'issue:6', kind: 'issue', number: 6, title: '<b>Crash' };

function waiting() {
  let n = 0;
  let state = core.addProject(core.createWorkspace(), {
    id: 'p1',
    name: 'garden',
    repo: 'mira/garden',
  });
  state = core.addWorkflow(state, {
    id: 'w1',
    projectId: 'p1',
    preset: 'answer',
    block: () => `b${++n}`,
  });
  const run = { event, runId: 'r1', roomId: 'c1', byHand: true, device: mac };
  state = core.beginWorkflow(state, 'w1', run);
  const asks = { at: 'b2', kind: 'comment' as const, text: '</textarea><i>', results: {} };
  return core.settleRun(state, 'w1', 'r1', { state: 'waiting', asks, note: '' });
}
const shown = (device: string) => {
  const state = waiting();
  return workflowSection(state, state.projects![0]!, { device, busy: new Set() });
};

test('a question can be answered only on the computer that holds the work', () => {
  assert.match(shown('mac').asks, /Post comment/);
  const other = shown('laptop').asks;
  assert.doesNotMatch(other, /Post comment|Do not post/);
  assert.match(other, /Studio &lt;Mac&gt; can go on with it/);
  assert.match(other, /<textarea[^>]* readonly/);
});

test('words of strangers stay words', () => {
  const { asks, list } = shown('mac');
  assert.doesNotMatch(asks + list, /<b>Crash|<\/textarea><i>/);
  assert.match(asks, /&lt;\/textarea&gt;&lt;i&gt;/);
});

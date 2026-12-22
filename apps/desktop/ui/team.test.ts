import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from '@maxelle/core';
import { teamView } from './views/team.js';

const now = new Date(2026, 11, 22, 10, 0);
const routine = {
  id: 'news',
  title: 'Morning news',
  agentId: 'maxelle',
  instruction: 'Collect the news.',
  days: [0, 1, 2, 3, 4, 5, 6],
  time: '09:00',
};

test('the team page shows every agent and the work of the chosen one in time order', () => {
  let state = core.addTask(core.createWorkspace(), { title: 'Someday', agentId: 'maxelle' });
  state = core.addTask(state, { title: 'Pay <rent>', agentId: 'maxelle', date: '2026-12-20' });
  state = core.addTask(state, { title: 'Call Anna', agentId: 'mira', date: '2026-12-22' });
  state = core.saveAutomation(state, routine);
  const html = teamView(state, 'maxelle', { now });
  for (const agent of state.agents)
    assert.ok(html.includes(`data-action="team-show" data-id="${agent.id}"`));
  assert.equal(html.match(/aria-pressed="true"/g)?.length, 1);
  assert.ok(html.includes('1 task overdue') && html.includes('Tomorrow at 09:00'));
  assert.ok(!html.includes('Call Anna') && !html.includes('<rent>'));
  const at = ['Pay &lt;rent&gt;', 'Morning news', 'Someday'].map((title) => html.indexOf(title));
  assert.deepEqual(
    at,
    [...at].sort((a, b) => a - b),
  );
  assert.ok(at[0] > 0);
  assert.ok(teamView(state, 'mira', { now }).includes('Call Anna'));
});

test('an agent at work is marked, and a removed choice falls back to the first agent', () => {
  const state = core.saveAutomation(core.createWorkspace(), routine);
  const running = new Set(['news']);
  const html = teamView(state, 'gone', { now, running });
  assert.ok(html.includes('Running now') && html.includes('>Working<'));
  assert.ok(html.includes('data-key="crew:maxelle"'));
});

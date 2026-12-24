import assert from 'node:assert/strict';
import test from 'node:test';
import { play, driving } from '../live/agent.js';
import { budgeted, OverBudget, type Llm } from '../live/llm.js';
import { scenarios } from '../live/scenarios.js';
import { walk } from '../harness/walk.js';

/** Stands in for the live model: it plays these moves and then gives this verdict. */
function scripted(moves: object[], results: object[]): Llm {
  return async (system) => ({
    text: JSON.stringify(system === driving ? (moves.shift() ?? { action: 'done' }) : { results }),
    inputTokens: 1000,
    outputTokens: 100,
  });
}

walk('the agent runner drives the app by roles and names, and judges it', async (open) => {
  const scenario = scenarios.find(({ id }) => id === 'rename-me')!;
  const app = await open(scenario.options());
  const outcome = await play(
    app,
    scenario,
    scripted(
      [
        { action: 'click', role: 'button', name: 'Settings' },
        { action: 'click', role: 'button', name: 'No such button' },
        { action: 'fill', role: 'textbox', name: 'Name', text: 'Alex' },
        { action: 'click', role: 'button', name: 'Save profile' },
        { action: 'done', summary: 'Renamed.' },
      ],
      [{ met: true, evidence: 'The profile says Alex.' }],
    ),
  );
  assert.equal(app.workspace().profile.name, 'Alex', outcome.done.join('\n'));
  assert.match(outcome.done[1]!, /failed/);
  // The judge answered for one of two expectations, so the other is not taken as met.
  assert.deepEqual(
    outcome.results.map(({ met }) => met),
    [true, false],
  );
  assert.equal(outcome.passed, false);
});

test('a request that could break a budget is never sent', async () => {
  let sent = 0;
  const money = budgeted(
    async () => (sent++, { text: '', inputTokens: 100_000, outputTokens: 0 }),
    { input: 1, output: 10 },
    0.15,
  );
  const first = money.scenario(0.1);
  await first.ask('', '', 100);
  await assert.rejects(first.ask('', '', 100), OverBudget);
  const second = money.scenario(1);
  await assert.rejects(second.ask('', '', 6000), /run/);
  assert.equal(sent, 1);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from './index.js';

const now = new Date('2026-12-23T10:00:00.000Z');
const later = (hours: number) => new Date(now.getTime() + hours * 3_600_000);
const mac = { id: 'mac', name: 'MacBook' };
const mini = { id: 'mini', name: 'Mac mini' };

function room() {
  const agent = core.createWorkspace().agents[0]!.id;
  let state = core.createRoom(core.createWorkspace(), {
    id: 'r',
    title: 'Trip',
    agentIds: [agent],
  });
  state = core.addMessage(state, 'r', { id: 'm', role: 'user', text: 'Plan it.' });
  return { state, agent };
}
const ask = (state: core.Workspace) => state.rooms[0]!.messages[0]!.ask;

test('a question waits, one computer takes it, and the answer clears it', () => {
  const { state, agent } = room();
  const asked = core.askComputer(state, 'r', [agent, 'stranger'], now);
  assert.deepEqual(ask(asked), { state: 'waiting', agentIds: [agent], at: now.toISOString() });
  assert.deepEqual(core.parseWorkspace(JSON.parse(JSON.stringify(asked))), asked);
  const mine = core.claimAsks(asked, mac, now);
  assert.equal(core.asksWait(mine, now), false);
  assert.deepEqual(core.claimedAsks(mine, 'mac'), [
    { roomId: 'r', messageId: 'm', agentIds: [agent] },
  ]);
  assert.deepEqual(core.claimedAsks(mine, 'mini'), []);
  assert.equal(core.claimAsks(mine, mini, now), mine);
  assert.equal(ask(core.endAsk(mine, 'm')), undefined);
  assert.equal(ask(core.endAsk(mine, 'm', 'No key.'))?.error, 'No key.');
});

test('an old question stays unanswered and interrupted work is not repeated', () => {
  const { state, agent } = room();
  const asked = core.askComputer(state, 'r', [agent], now);
  assert.equal(core.asksWait(asked, later(13)), false);
  assert.equal(core.claimAsks(asked, mac, later(13)), asked);
  const mine = core.claimAsks(asked, mac, now);
  assert.equal(core.interruptAsks(mine, 'mini'), mine);
  const stopped = core.interruptAsks(mine, 'mac');
  assert.equal(ask(stopped)?.state, 'failed');
  assert.deepEqual(core.claimedAsks(stopped, 'mac'), []);
});

test('a change to a document waits for a computer that holds it', () => {
  const { state, agent } = room();
  const asked = core.askComputer(state, 'r', [agent], now, 'plan');
  assert.deepEqual(core.parseWorkspace(JSON.parse(JSON.stringify(asked))), asked);
  const without = ({ document }: core.MessageAsk) => !document;
  assert.equal(core.asksWait(asked, now, without), false);
  assert.equal(core.claimAsks(asked, mac, now, without), asked);
  const mine = core.claimAsks(asked, mac, now, ({ document }) => document === 'plan');
  assert.equal(core.claimedAsks(mine, 'mac')[0]?.document, 'plan');
});

test('only the last words of the person can be a question', () => {
  const { state, agent } = room();
  const answered = core.addMessage(state, 'r', {
    role: 'assistant',
    agentId: agent,
    text: 'Done.',
  });
  assert.equal(core.askComputer(answered, 'r', [agent], now).rooms[0]!.messages[0]!.ask, undefined);
});

test('the cloud answers after a computer had its chance, and never for a model on a computer', () => {
  const { state, agent } = room();
  const waiting = core.askComputer(state, 'r', [agent], now);
  const may = (from: core.Workspace, at: Date) =>
    core.asksWait(from, at, core.cloudAnswers(from, at));
  assert.equal(may(waiting, new Date(now.getTime() + 10_000)), false);
  assert.equal(may(waiting, new Date(now.getTime() + 30_000)), true);
  for (const provider of ['ollama', 'codex-sdk', 'claude-sdk'] as const) {
    const own = core.setAgentModel(waiting, agent, { provider, model: 'm' });
    assert.equal(may(own, later(1)), false);
    assert.equal(core.cloudCan(own, [agent]), false);
  }
  const paper = core.askComputer(state, 'r', [agent], now, 'not-here');
  assert.equal(may(paper, later(1)), false);
});

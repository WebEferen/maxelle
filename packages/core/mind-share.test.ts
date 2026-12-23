import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from './index.js';

const at = new Date('2026-12-23T10:00:00.000Z');
const later = new Date('2026-12-23T11:00:00.000Z');
const mac = { id: 'mac', name: 'MacBook' };
const talked = () =>
  core.addMessage(
    core.createRoom(core.createWorkspace(), { id: 'r', title: 'Trip', agentIds: ['mira'] }),
    'r',
    { role: 'assistant', agentId: 'mira', text: 'Done.' },
  );

test('the same content does not make a new copy, a change does', () => {
  const state = talked();
  const first = core.shareMind(state, core.mindSnapshot(core.mindOf(state, {}, at), mac, at));
  assert.equal(first.minds?.length, 1);
  assert.equal(
    core.shareMind(first, core.mindSnapshot(core.mindOf(first, {}, at), mac, later)),
    first,
  );
  const more = core.addMessage(first, 'r', { role: 'assistant', agentId: 'mira', text: 'Also.' });
  const next = core.shareMind(more, core.mindSnapshot(core.mindOf(more, {}, at), mac, later));
  assert.equal(next.minds?.length, 1);
  assert.equal(core.latestMind(next)?.at, later.toISOString());
  assert.deepEqual(core.parseWorkspace(JSON.parse(JSON.stringify(next))), next);
});

test('a broken copy or wish is left out and the workspace still opens', () => {
  const state = core.parseWorkspace({
    ...talked(),
    minds: [{ version: 1, nodes: 'no' }],
    mindAsks: [{ id: 'x' }, null],
  });
  assert.deepEqual([state.minds, state.mindAsks], [[], []]);
});

test('a later wish for the same thing replaces the earlier one', () => {
  let state = core.askMind(talked(), 'mac', { kind: 'correct', node: 'a', text: 'One' }, at);
  state = core.askMind(state, 'mac', { kind: 'forget', node: 'a' }, later);
  assert.deepEqual(
    state.mindAsks?.map(({ request }) => request),
    [{ kind: 'forget', node: 'a' }],
  );
  assert.deepEqual(core.dropMindAsk(state, state.mindAsks![0]!.id).mindAsks, []);
});

test('a copy always fits into one sealed record', () => {
  const nodes = Array.from({ length: 120 }, (_, index) => ({
    id: 'note:' + index,
    group: 'memory' as const,
    title: 'ż'.repeat(60),
    detail: 'ż'.repeat(600),
    evidence: { source: 'You', count: 1, since: '' },
    strength: 0.5,
    use: 'ż',
    actions: [{ label: 'Correct', action: 'assist-note-edit', id: 'n', text: 'ż'.repeat(4000) }],
  }));
  const text = core.encodeMindSnapshot(core.mindSnapshot({ nodes, links: [] }, mac, at));
  assert.ok(new TextEncoder().encode(text).length <= 200_000);
});

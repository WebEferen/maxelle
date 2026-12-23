import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from './index.js';

const at = (day: number, hour: number) => new Date(2026, 11, day, hour, 0);
const now = at(22, 12);

function learned(): core.Workspace {
  let state = core.createRoom(core.createWorkspace(), { id: 'r', agentIds: ['mira'] });
  state = core.saveMemory(
    state,
    { id: 'n1', text: 'Keep answers short.', scope: { kind: 'agent', id: 'mira' } },
    at(2, 9),
  );
  state = core.saveMemory(
    state,
    { id: 'n2', text: 'Likes plain words.', scope: { kind: 'user' }, status: 'inferred' },
    at(3, 9),
  );
  return core.saveAutomation(
    state,
    {
      id: 'a',
      title: 'News',
      agentId: 'mira',
      instruction: 'Sum up news',
      days: [1],
      time: '09:00',
    },
    at(4, 9),
  );
}

test('a new person has nothing learned', () => {
  assert.deepEqual(core.mindOf(core.createWorkspace(), {}, now), { nodes: [], links: [] });
});

test('nodes come from stored records, strongest first, with links to their agent', () => {
  const state = learned();
  const map = core.mindOf(state, {}, now);
  assert.deepEqual(map.nodes.map((node) => node.id).sort(), [
    'agent:mira',
    'automation:a',
    'note:n1',
    'note:n2',
  ]);
  const strengths = map.nodes.map((node) => node.strength);
  assert.deepEqual(
    strengths,
    [...strengths].sort((a, b) => b - a),
  );
  assert.ok(strengths.every((value) => value >= 0 && value <= 1));
  assert.deepEqual(map.links.map((link) => link.to).sort(), ['automation:a', 'note:n1']);
  assert.deepEqual(core.mindOf(state, {}, now), map);
});

test('times are named only when there is enough to say it', () => {
  const activity = (count: number) =>
    core.patchAssistant(core.setRoutineSources(core.createWorkspace(), true, ['tasks']), {
      activity: Array.from({ length: count }, (_, i) => ({
        id: 't' + i,
        source: 'tasks' as const,
        title: 'x',
        at: at(1 + (i % 7), 9).toISOString(),
      })),
    });
  assert.deepEqual(core.mindOf(activity(8), {}, now).nodes, []);
  assert.equal(core.mindOf(activity(14), {}, now).nodes[0]?.id, 'time:hours');
});

test('a snapshot survives encoding and keeps no app actions', () => {
  const snapshot = core.mindSnapshot(
    core.mindOf(learned(), {}, now),
    { id: 'me', name: 'Mac' },
    now,
  );
  assert.deepEqual(core.decodeMindSnapshot(core.encodeMindSnapshot(snapshot)), snapshot);
  const note = snapshot.nodes.find((node) => node.id === 'note:n1')!;
  assert.equal(note.correct, 'Keep answers short.');
  assert.equal(note.forget, 'Forget');
  assert.ok(!('actions' in note));
});

test('a snapshot is cut to its limits', () => {
  let state = core.createWorkspace();
  for (let i = 0; i < 200; i++)
    state = core.saveMemory(state, { id: 'n' + i, text: 'x'.repeat(600), scope: { kind: 'user' } });
  const snapshot = core.mindSnapshot(core.mindOf(state, {}, now), { id: 'me', name: 'Mac' }, now);
  assert.equal(snapshot.nodes.length, core.mindLimit);
  core.decodeMindSnapshot(core.encodeMindSnapshot(snapshot));
});

test('a damaged or foreign snapshot is refused', () => {
  const good = core.mindSnapshot(core.mindOf(learned(), {}, now), { id: 'me', name: 'Mac' }, now);
  const bad = [
    'nonsense',
    JSON.stringify({ ...good, version: 2 }),
    JSON.stringify({ ...good, extra: 1 }),
    JSON.stringify({ ...good, nodes: [{ ...good.nodes[0], strength: 2 }] }),
    JSON.stringify({ ...good, nodes: [good.nodes[0], good.nodes[0]], links: [] }),
    JSON.stringify({ ...good, links: [{ from: 'x', to: 'y' }] }),
  ];
  for (const source of bad) assert.throws(() => core.decodeMindSnapshot(source));
});

test('requests are decoded strictly', () => {
  assert.deepEqual(core.decodeMindRequest({ kind: 'forget', node: 'note:n1', more: 1 }), {
    kind: 'forget',
    node: 'note:n1',
  });
  assert.equal(core.decodeMindRequest({ kind: 'correct', node: 'note:n1', text: ' ' }), undefined);
  assert.equal(core.decodeMindRequest({ kind: 'erase', node: 'note:n1' }), undefined);
});

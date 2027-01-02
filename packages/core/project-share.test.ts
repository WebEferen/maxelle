import assert from 'node:assert/strict';
import test from 'node:test';
import * as core from './index.js';

const now = new Date('2027-01-02T10:00:00Z');
const mac = { id: 'mac', name: 'Studio' };
const board = {
  issues: [{ number: 6, title: 'It crashes', labels: ['bug'] }],
  pulls: [],
  runs: [{ id: 9, name: 'Tests', branch: 'main', state: 'failed' }],
};
function workspace() {
  let n = 0;
  const made = core.addProject(core.createWorkspace(), {
    id: 'p1',
    name: 'garden',
    repo: 'mira/garden',
  });
  return core.addWorkflow(made, {
    id: 'w1',
    projectId: 'p1',
    preset: 'answer',
    block: () => `b${++n}`,
  });
}

test('the copy changes only with what is on GitHub, and survives being read again', () => {
  const shared = core.shareProject(workspace(), 'p1', mac, board, now);
  assert.equal(core.shareProject(shared, 'p1', mac, board, new Date()), shared);
  assert.deepEqual(core.shareOf(core.parseWorkspace(shared), 'p1'), core.shareOf(shared, 'p1'));
  assert.equal(core.sharedExamples(shared, 'w1')[0]?.key, 'issue:6');
  assert.deepEqual(core.removeProject(shared, 'p1').projectShares, []);
});

test('a phone starts a workflow once, on the computer that shares the project', () => {
  const plain = workspace();
  assert.throws(() => core.askWorkflow(plain, 'w1', 'issue:6', now), /on your computer first/);
  const shared = core.shareProject(plain, 'p1', mac, board, now);
  const asked = core.askWorkflow(shared, 'w1', 'issue:6', now);
  assert.equal(core.askWorkflow(asked, 'w1', 'issue:6', now), asked);
  assert.equal(core.projectAsksFor(asked, 'laptop', now).due.length, 0);
  assert.equal(core.projectAsksFor(asked, 'mac', now).due.length, 1);
  const later = new Date(now.getTime() + 13 * 3_600_000);
  assert.equal(core.projectAsksFor(asked, 'mac', later).stale.length, 1);
  const off = core.unshareProject(asked, 'p1');
  assert.equal(core.projectAsksFor(off, 'mac', now).due.length, 0);
});

test('what cannot be read is left out', () => {
  assert.deepEqual(core.decodeProjectShares([{ id: 'p1' }, null, 7]), []);
  const ask = { id: 'a', projectId: 'p1', workflowId: 'w1', at: now.toISOString() };
  assert.deepEqual(core.decodeProjectAsks([{ ...ask, event: 'rm -rf' }, 'x']), []);
});

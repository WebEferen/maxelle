import assert from 'node:assert/strict';
import test from 'node:test';
import { agentShape, newId } from './index.js';

test('Maxelle keeps the logo for herself and a new agent always looks the same', () => {
  assert.equal(agentShape('maxelle'), 'maxelle');
  assert.equal(agentShape('mira'), 'mira');
  const ids = Array.from({ length: 200 }, newId);
  assert.deepEqual(ids.map(agentShape), ids.map(agentShape));
  assert.equal(new Set(ids.map(agentShape)).size, 6);
  assert.ok(ids.every((id) => agentShape(id).startsWith('shape-')));
});

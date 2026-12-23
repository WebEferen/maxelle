import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createSphereView,
  faceSphere,
  hitSphere,
  layoutSphere,
  projectPoint,
  sphereVertices,
  stride,
} from './mind-sphere.js';

const layout = layoutSphere(
  Array.from({ length: 120 }, (_, i) => ({
    id: 'n' + i,
    group: i % 2 ? ('memory' as const) : ('help' as const),
    strength: (i % 10) / 10,
  })),
);
const size = { width: 600, height: 500 };

test('a chosen node turns to the front and can be hit there', () => {
  const node = layout.nodes[7]!;
  const view = createSphereView();
  faceSphere(view, node.way, true);
  const tip = {
    x: node.way.x * node.reach,
    y: node.way.y * node.reach,
    z: node.way.z * node.reach,
  };
  const at = projectPoint(tip, view, size);
  assert.ok(Math.hypot(at.x - 300, at.y - 250) < 110 && at.depth > 0.5);
  assert.ok(hitSphere(layout, view, size, at.x, at.y));
});

test('a stronger node has a longer ray and everything stays on the stage', () => {
  const view = createSphereView();
  const data = sphereVertices(layout, {}, { view, size });
  assert.equal(data.length % stride, 0);
  assert.ok(layout.nodes[9]!.reach > layout.nodes[0]!.reach);
  for (let i = 0; i < data.length; i += stride) {
    const at = projectPoint({ x: data[i]!, y: data[i + 1]!, z: data[i + 2]! }, view, size);
    assert.ok(at.x > 0 && at.x < size.width && at.y > 0 && at.y < size.height);
  }
});

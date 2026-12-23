import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  align,
  applySceneOps,
  blankScene,
  decodeScene,
  groupItems,
  regroup,
  removeItems,
  reorderItems,
  sceneText,
  turnTogether,
  ungroupItems,
  units,
  wholeUnits,
  type Scene,
} from './index.js';

const rect = (id: string, x: number, groups?: string[]) => ({
  id,
  type: 'shape',
  shape: 'rect',
  x,
  y: x,
  width: 10,
  height: 10,
  ...(groups ? { groups } : {}),
});
const scene = (items: object[]): Scene =>
  decodeScene({ ...blankScene('slides'), pages: [{ id: 'p1', width: 1280, height: 720, items }] });
const names = (s: Scene) => s.pages[0]!.items.map((i) => `${i.id}:${i.groups?.join('.') ?? ''}`);

test('a decoded page keeps the parts of a group together and drops groups of one', () => {
  const s = scene([
    rect('a', 0, ['g1']),
    rect('b', 20),
    rect('c', 40, ['g1', 'g2', 'bad id!']),
    rect('d', 60, ['g3']),
  ]);
  assert.deepEqual(names(s), ['a:g1', 'c:g1', 'b:', 'd:']);
});

test('group, ungroup, nest and order', () => {
  let s = scene([rect('a', 0), rect('b', 20), rect('c', 40), rect('d', 60)]);
  s = groupItems(s, 'p1', new Set(['a', 'c']), 'g1');
  assert.deepEqual(names(s), ['b:', 'a:g1', 'c:g1', 'd:']);
  s = groupItems(s, 'p1', new Set(['a', 'd']), 'g2');
  assert.deepEqual(names(s), ['b:', 'a:g2.g1', 'c:g2.g1', 'd:g2']);
  assert.equal(wholeUnits(s.pages[0]!.items, new Set(['c'])).flat().length, 3);
  assert.equal(wholeUnits(s.pages[0]!.items, new Set(['c']), ['g2']).flat().length, 2);
  s = reorderItems(s, 'p1', new Set(['a']), 'back');
  assert.deepEqual(names(s), ['a:g2.g1', 'c:g2.g1', 'd:g2', 'b:']);
  s = reorderItems(s, 'p1', new Set(['d']), 'back', ['g2']);
  assert.deepEqual(names(s), ['d:g2', 'a:g2.g1', 'c:g2.g1', 'b:']);
  s = ungroupItems(s, 'p1', new Set(['a']));
  assert.deepEqual(names(s), ['d:', 'a:g1', 'c:g1', 'b:']);
  assert.deepEqual(names(removeItems(s, 'p1', new Set(['a']))), ['d:', 'c:', 'b:']);
});

test('a group aligns as one and copies get groups of their own', () => {
  const s = scene([rect('a', 100, ['g1']), rect('b', 130, ['g1']), rect('c', 300)]);
  const moves = align(s.pages[0]!.items, 'left', { x: 0, y: 0, width: 1280, height: 720 });
  assert.deepEqual(
    [...moves.values()].map((m) => m.x),
    [100, 130, 100],
  );
  let n = 0;
  const copies = regroup(s.pages[0]!.items, () => `n${++n}`, ['outer']);
  assert.deepEqual(
    copies.map((i) => i.groups),
    [['outer', 'n1'], ['outer', 'n1'], ['outer']],
  );
  assert.equal(units(copies, 1).length, 2);
});

test('an agent groups, moves a group as one and removes it', () => {
  const made = applySceneOps(scene([rect('a', 0), rect('b', 20), rect('c', 400)]), [
    { op: 'group', ids: ['a', 'b'], id: 'pair' },
    { op: 'align', ids: ['pair', 'c'], to: 'top' },
  ]);
  assert.deepEqual(made.skipped, []);
  const [a, b, c] = made.scene.pages[0]!.items;
  assert.deepEqual([a!.y, b!.y, c!.y], [0, 20, 0]);
  assert.ok(sceneText(made.scene, 'm').includes(`a in group ${a!.groups![0]}`));
  const gone = applySceneOps(made.scene, [{ op: 'remove', id: a!.groups![0] }]).scene;
  assert.deepEqual(names(gone), ['c:']);
});

test('several items turn around a shared middle', () => {
  const items = scene([rect('a', 0), rect('b', 100)]).pages[0]!.items;
  const turned = turnTogether(items, 180, { x: 55, y: 55 });
  assert.deepEqual(turned.get('a'), { x: 100, y: 100, rotation: 180 });
  assert.deepEqual(turned.get('b'), { x: 0, y: 0, rotation: 180 });
});

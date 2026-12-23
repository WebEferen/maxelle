import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applySceneOps,
  blankScene,
  cropTo,
  decodeItem,
  imageFrame,
  pageSvg,
  roughMeasure,
  type ImageItem,
} from './index.js';

const image = (extra: object = {}) =>
  decodeItem({
    id: 'a',
    type: 'image',
    file: 'f1',
    x: 100,
    y: 100,
    width: 200,
    height: 200,
    ...extra,
  }) as ImageItem;

test('a picture without the new fields is stretched as before', () => {
  const { visible, source } = imageFrame(image());
  assert.deepEqual(source, visible);
  const page = { ...blankScene('slides').pages[0]!, items: [image()] };
  assert.ok(!pageSvg(page, { theme: 'dark', measure: roughMeasure }).includes('clipPath'));
});

test('fill covers the box and fit stays inside it', () => {
  const filled = imageFrame(image({ ratio: 2, fit: 'fill' }));
  assert.deepEqual(filled.source, { x: -100, y: 0, width: 400, height: 200 });
  assert.equal(filled.visible.width, 200);
  const fitted = imageFrame(image({ ratio: 2, fit: 'fit' }));
  assert.deepEqual(fitted.visible, { x: 0, y: 50, width: 200, height: 100 });
});

test('cropping is bounded and leaves the picture where it lies', () => {
  assert.deepEqual(image({ crop: [2, 'x', 2, -1] }).crop, [0.475, 0, 0.475, 0]);
  assert.equal(image({ crop: [0, 0, 0, 0] }).crop, undefined);
  const item = image({ ratio: 1, fit: 'fill' });
  const next = { ...item, ...cropTo(item, { x: 50, y: 0, width: 150, height: 100 }) } as ImageItem;
  assert.deepEqual([next.x, next.y, next.width, next.height], [150, 100, 150, 100]);
  assert.deepEqual(next.crop, [0.25, 0, 0, 0.5]);
  const { source } = imageFrame(next);
  assert.deepEqual([next.x + source.x, next.y + source.y, source.width], [100, 100, 200]);
  const turned = image({ ratio: 1, rotation: 90 });
  const half = { ...turned, ...cropTo(turned, { x: 0, y: 0, width: 100, height: 200 }) };
  assert.deepEqual([Math.round(half.x!), Math.round(half.y!)], [150, 50]);
});

test('rounded corners clip, and an agent gets the shape of a picture it places again', () => {
  const page = { ...blankScene('slides').pages[0]!, items: [image({ radius: 20 })] };
  assert.match(
    pageSvg(page, { theme: 'dark', measure: roughMeasure }),
    /<clipPath id="clip-a"><rect [^>]*rx="20"/,
  );
  const scene = blankScene('slides');
  scene.pages[0]!.items = [image({ ratio: 2 })];
  const [, placed] = applySceneOps(scene, [
    { op: 'add', page: 1, item: { type: 'image', file: 'f1', width: 100, height: 100 } },
  ]).scene.pages[0]!.items as ImageItem[];
  assert.deepEqual([placed!.ratio, placed!.fit], [2, 'fill']);
});

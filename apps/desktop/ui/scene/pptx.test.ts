import assert from 'node:assert/strict';
import { test } from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  applySceneOps,
  imageFrame,
  type ImageItem,
  type TableItem,
  blankScene,
  type Item,
  type Scene,
  type TextItem,
} from '@maxelle/core';
import { importPptx, parseXml } from './pptx-import.js';
import { pptxBytes } from './pptx.js';

const png = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  ),
  (c) => c.charCodeAt(0),
);

function deck(): Scene {
  return applySceneOps(blankScene('slides', 'light'), [
    { op: 'layout', page: 1, layout: 'title', title: 'Tom & <Jerry>', subtitle: 'Second' },
    {
      op: 'add-page',
      layout: 'bullets',
      title: 'Goals',
      bullets: ['One', 'Two'],
      notes: 'Say it.\nTwice.',
    },
    {
      op: 'add',
      page: 1,
      item: {
        type: 'shape',
        shape: 'ellipse',
        x: 100,
        y: 500,
        width: 200,
        height: 100,
        fill: '#ff0000',
        rotation: 30,
      },
    },
    {
      op: 'add',
      page: 1,
      item: { type: 'shape', shape: 'arrow', x: 400, y: 500, width: 200, height: 20, rotation: 45 },
    },
  ]).scene;
}

/** Every tag is closed and every relationship leads somewhere. */
function sound(files: Record<string, Uint8Array>): void {
  for (const [name, data] of Object.entries(files)) {
    if (!/\.(xml|rels)$/.test(name)) continue;
    const source = strFromU8(data);
    const open: string[] = [];
    for (const [, close, tag, alone] of source.matchAll(/<(\/?)([A-Za-z][\w:.-]*)[^<>]*?(\/?)>/g))
      if (close) assert.equal(open.pop(), tag, name);
      else if (!alone) open.push(tag!);
    assert.deepEqual(open, [], name);
    if (!name.endsWith('.rels')) continue;
    const folder = name.replace(/_rels\/[^/]+$/, '');
    for (const [, target] of source.matchAll(/Target="([^"]+)"/g)) {
      const path = new URL(target!, 'file:///' + folder).pathname.slice(1);
      assert.ok(files[path], `${name} points to ${target}`);
    }
  }
  for (const [, part] of strFromU8(files['[Content_Types].xml']!).matchAll(/PartName="\/([^"]+)"/g))
    assert.ok(files[part!], part);
}

test('a deck goes to pptx with its text, shapes, pictures and notes and comes back', async () => {
  const scene = deck();
  scene.pages[1]!.items.push({
    id: 'pic',
    type: 'image',
    file: 'f1',
    x: 700,
    y: 300,
    width: 300,
    height: 200,
    rotation: 0,
  });
  const data = pptxBytes(scene, new Map([['f1', { data: png, type: 'png' }]]));
  const files = unzipSync(data);
  sound(files);
  const first = strFromU8(files['ppt/slides/slide1.xml']!);
  assert.match(first, /<a:t>Tom &#38; &#60;Jerry&#62;<\/a:t>/);
  assert.match(first, /typeface="Cambria"/);
  assert.ok(files['ppt/media/image1.png']);

  const added: File[] = [];
  const back = await importPptx(data, async (file) => (added.push(file), 'new1'));
  assert.deepEqual(back.leftOut, []);
  assert.equal(added.length, 1);
  assert.equal(back.scene.pages.length, 2);
  assert.equal(back.scene.pages[1]!.notes, 'Say it.\nTwice.');
  assert.equal(back.scene.pages[0]!.background, '#fbfaf7');
  const texts = back.scene.pages.flatMap((page) =>
    page.items.filter((i): i is TextItem => i.type === 'text'),
  );
  assert.deepEqual(
    texts.map((t) => t.text),
    ['Tom & <Jerry>', 'Second', 'Goals', 'One\nTwo'],
  );
  assert.equal(texts[3]!.bullets, true);
  const title = scene.pages[0]!.items.find((i): i is TextItem => i.type === 'text')!;
  assert.ok(Math.abs(texts[0]!.size - title.size) < 0.5);
  assert.ok(Math.abs(texts[0]!.x - title.x) < 0.5);
  assert.equal(texts[0]!.font, 'serif');
  const shapes = back.scene.pages[0]!.items.filter(
    (i): i is Extract<Item, { type: 'shape' }> => i.type === 'shape',
  );
  assert.deepEqual(
    shapes.map((s) => s.shape),
    ['rect', 'ellipse', 'arrow'],
  );
  assert.deepEqual([shapes[1]!.rotation, shapes[1]!.fill], [30, '#ff0000']);
  assert.deepEqual(
    [Math.round(shapes[2]!.rotation), Math.round(shapes[2]!.x), Math.round(shapes[2]!.width)],
    [45, 400, 200],
  );
  const faded = applySceneOps(scene, [
    { op: 'change', id: scene.pages[0]!.items.at(-2)!.id, set: { opacity: 0.4 } },
    {
      op: 'add',
      page: 1,
      item: {
        type: 'text',
        text: 'on a card',
        x: 100,
        y: 600,
        width: 300,
        height: 60,
        fill: 'surface',
      },
    },
    {
      op: 'add',
      page: 1,
      item: { type: 'shape', shape: 'line', x: 100, y: 100, width: 200, height: 20, rotation: 200 },
    },
  ]).scene;
  const again = (await importPptx(pptxBytes(faded, new Map()), async () => 'x')).scene.pages[0]!
    .items;
  assert.equal(again.find((i) => i.type === 'shape' && i.shape === 'ellipse')!.opacity, 0.4);
  const card = again.find((i): i is TextItem => i.type === 'text' && i.text === 'on a card')!;
  assert.deepEqual([card.fill, card.x, card.width], ['#eeece6', 100, 300]);
  const line = again.at(-1) as Extract<Item, { type: 'shape' }>;
  assert.deepEqual(
    [
      line.shape,
      Math.round(line.x),
      Math.round(line.y),
      Math.round(line.width),
      Math.round(line.rotation),
    ],
    ['line', 100, 100, 200, 200],
  );
  const picture = back.scene.pages[1]!.items.at(-1)!;
  assert.deepEqual(
    [picture.type, Math.round(picture.x), Math.round(picture.width)],
    ['image', 700, 300],
  );
});

test('what cannot be read is named', async () => {
  const files = unzipSync(pptxBytes(deck(), new Map()));
  const name = 'ppt/slides/slide1.xml';
  files[name] = strToU8(
    strFromU8(files[name]!)
      .replace(
        '</p:spTree>',
        '<p:graphicFrame><p:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></p:xfrm><a:graphic><a:graphicData><c:chart r:id="x"/></a:graphicData></a:graphic></p:graphicFrame></p:spTree>',
      )
      .replace('</p:sld>', '<p:transition/></p:sld>'),
  );
  const { leftOut } = await importPptx(zipSync(files), async () => 'x');
  assert.deepEqual(leftOut, ['charts', 'slide transitions']);
});

test('a file that is not a presentation is refused, and entities stay text', async () => {
  await assert.rejects(
    importPptx(zipSync({ 'a.txt': strToU8('a') }), async () => 'x'),
    /not a PowerPoint/,
  );
  await assert.rejects(importPptx(strToU8('no zip'), async () => 'x'));
  const doc = parseXml('<!DOCTYPE x [<!ENTITY e "boom">]><a t="&amp;&e;">&e;<b/></a>');
  assert.equal(doc.children.at(-1)!.name, 'a');
});

test('styles and links of words go to pptx and come back', async () => {
  const scene = applySceneOps(blankScene('slides', 'light'), [
    {
      op: 'add',
      page: 1,
      item: {
        type: 'text',
        text: 'Plain **bold** *slanted* [red]{color=#ff0000 size=40} [site](https://a.example/?a=1&b=2)',
        x: 100,
        y: 100,
        width: 900,
        height: 120,
      },
    },
  ]).scene;
  const data = pptxBytes(scene, new Map());
  const files = unzipSync(data);
  assert.match(
    strFromU8(files['ppt/slides/_rels/slide1.xml.rels']!),
    /Target="https:\/\/a\.example\/\?a=1&#38;b=2" TargetMode="External"/,
  );
  const { scene: back, leftOut } = await importPptx(data, async () => 'x');
  assert.deepEqual(leftOut, []);
  const [was] = scene.pages[0]!.items as TextItem[];
  const [now] = back.pages[0]!.items as TextItem[];
  assert.equal(now!.text, was!.text);
  const near = (runs: TextItem['runs']) =>
    runs!.map((run) => ({ ...run, ...(run.size ? { size: Math.round(run.size) } : {}) }));
  assert.deepEqual(near(now!.runs), near(was!.runs));
});

test('groups go to pptx and come back', async () => {
  const rect = (x: number, groups?: string[]) => ({
    op: 'add',
    page: 1,
    item: {
      type: 'shape',
      shape: 'rect',
      x,
      y: 100,
      width: 100,
      height: 80,
      ...(groups ? { groups } : {}),
    },
  });
  const { scene } = applySceneOps(blankScene('slides'), [
    rect(100, ['a', 'b']),
    rect(250, ['a', 'b']),
    rect(400, ['a']),
    rect(600),
  ]);
  const data = pptxBytes(scene, new Map());
  assert.equal(strFromU8(unzipSync(data)['ppt/slides/slide1.xml']!).split('<p:grpSp>').length, 3);
  const { scene: back, leftOut } = await importPptx(data, async () => 'x');
  assert.deepEqual(leftOut, []);
  const items = back.pages[0]!.items;
  assert.deepEqual(
    items.map((i) => i.x),
    [100, 250, 400, 600],
  );
  assert.deepEqual(
    items.map((i) => i.groups?.length ?? 0),
    [2, 2, 1, 0],
  );
  assert.equal(items[0]!.groups![1], items[1]!.groups![1]);
});

test('cropped, fitted and rounded pictures keep their look', async () => {
  const picture = {
    id: 'a',
    type: 'image' as const,
    file: 'f1',
    x: 100,
    y: 100,
    width: 400,
    height: 200,
    rotation: 0,
    ratio: 1,
    fit: 'fill' as const,
    crop: [0.1, 0, 0, 0] as [number, number, number, number],
    radius: 30,
  };
  const scene = blankScene('slides');
  scene.pages[0]!.items = [picture];
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const data = pptxBytes(scene, new Map([['f1', { data: png, type: 'png' }]]));
  const { scene: back, leftOut } = await importPptx(data, async () => 'x');
  assert.deepEqual(leftOut, []);
  const [now] = back.pages[0]!.items as ImageItem[];
  const seen = imageFrame(now!);
  const was = imageFrame(picture);
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    assert.ok(
      Math.abs(seen.source[key] - was.source[key]) < 0.5,
      key + JSON.stringify([now, seen, was]),
    );
  }
  assert.ok(Math.abs(now!.radius! - 30) < 0.5);
});

test('a table goes to pptx as a table and comes back, a chart as its shapes', async () => {
  const { scene } = applySceneOps(blankScene('slides'), [
    {
      op: 'add',
      page: 1,
      item: {
        type: 'table',
        rows: [
          ['Name', 'When'],
          ['Ship', 'May'],
        ],
        x: 100,
        y: 80,
        width: 600,
        height: 120,
      },
    },
    {
      op: 'add',
      page: 1,
      item: {
        type: 'chart',
        chart: 'line',
        labels: ['a', 'b'],
        series: [{ name: 's', values: [1, 2] }],
        x: 100,
        y: 300,
        width: 600,
        height: 300,
      },
    },
  ]);
  const data = pptxBytes(scene, new Map());
  const slide = strFromU8(unzipSync(data)['ppt/slides/slide1.xml']!);
  assert.ok(slide.includes('<a:tbl>'));
  const ids = [...slide.matchAll(/<p:cNvPr id="(\d+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  const { scene: back, leftOut } = await importPptx(data, async () => 'x');
  assert.deepEqual(leftOut, []);
  const [table] = back.pages[0]!.items as TableItem[];
  const was = scene.pages[0]!.items[0] as TableItem;
  assert.deepEqual(table!.rows, was.rows);
  assert.deepEqual(
    [table!.x, table!.y, table!.width, table!.header, table!.size],
    [100, 80, 600, true, 22],
  );
  assert.match(table!.fill, /^#/);
  assert.match(table!.stroke, /^#/);
  assert.ok(back.pages[0]!.items.length > 8);
});

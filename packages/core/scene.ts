/** The data of presentations and canvases, and the pure operations on it. */
import { gather, mostGroupDepth, tidyGroups, units } from './scene-groups.js';
import { decodeChartData, decodeRows } from './scene-data.js';
import { decodeRuns, type Run } from './scene-runs.js';

export type SceneKind = 'slides' | 'canvas';
export type ThemeName = 'dark' | 'light' | 'bold';
export type FontName = 'sans' | 'display' | 'serif' | 'mono';
/** '#rrggbb', 'none' or a token of the theme. */
export type Color = string;
export const colorTokens = [
  'background',
  'surface',
  'ink',
  'muted',
  'accent',
  'on-accent',
] as const;
export type ColorToken = (typeof colorTokens)[number];
export const shapeKinds = ['rect', 'ellipse', 'line', 'arrow'] as const;
export type ShapeKind = (typeof shapeKinds)[number];

interface Placed {
  id: string;
  name?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Degrees, clockwise, around the middle. */
  rotation: number;
  opacity?: number;
  /** The groups it is in, the outermost first. See scene-groups.ts. */
  groups?: string[];
}
export interface TextItem extends Placed {
  type: 'text';
  text: string;
  font: FontName;
  size: number;
  color: Color;
  fill: Color;
  bold: boolean;
  italic: boolean;
  align: 'left' | 'center' | 'right';
  valign: 'top' | 'middle' | 'bottom';
  lineHeight: number;
  bullets: boolean;
  /** Styles of parts of the text. */
  runs?: Run[];
}
export interface ShapeItem extends Placed {
  type: 'shape';
  shape: ShapeKind;
  fill: Color;
  stroke: Color;
  strokeWidth: number;
  radius: number;
}
export interface ImageItem extends Placed {
  type: 'image';
  /** Width of the whole picture over its height, needed to fill and to fit. */
  ratio?: number;
  /** Absent, the picture is stretched to the box. */
  fit?: 'fill' | 'fit';
  /** How much is cut from the left, top, right and bottom, as parts of the whole. */
  crop?: [number, number, number, number];
  radius?: number;
  /** The id of a file kept with the document. */
  file: string;
}
interface DataLook extends Placed {
  font: FontName;
  size: number;
  color: Color;
}
export interface TableItem extends DataLook {
  type: 'table';
  rows: string[][];
  header: boolean;
  /** Behind the first row when it is a header. */
  fill: Color;
  /** The lines between rows. */
  stroke: Color;
}
export interface ChartItem extends DataLook {
  type: 'chart';
  chart: 'bar' | 'line';
  labels: string[];
  series: { name: string; values: number[] }[];
}
export type Item = TextItem | ShapeItem | ImageItem | TableItem | ChartItem;

export interface Page {
  id: string;
  name: string;
  width: number;
  height: number;
  background: Color;
  notes?: string;
  /** Where a frame lies on a canvas. */
  x?: number;
  y?: number;
  items: Item[];
}
export interface Scene {
  version: 1;
  kind: SceneKind;
  theme: ThemeName;
  pages: Page[];
}

export const sceneLimits = {
  pages: 200,
  items: 1000,
  allItems: 5000,
  text: 20_000,
  allText: 1_000_000,
  notes: 10_000,
  name: 200,
  side: 20_000,
  far: 100_000,
} as const;

export interface Theme {
  label: string;
  colors: Readonly<Record<ColorToken, string>>;
  heading: { font: FontName; bold: boolean };
  body: FontName;
}
export const themes: Readonly<Record<ThemeName, Theme>> = {
  dark: {
    label: 'Graphite',
    colors: {
      background: '#141414',
      surface: '#232323',
      ink: '#f4f4f2',
      muted: '#a3a3a0',
      accent: '#f4f4f2',
      'on-accent': '#141414',
    },
    heading: { font: 'sans', bold: true },
    body: 'sans',
  },
  light: {
    label: 'Paper',
    colors: {
      background: '#fbfaf7',
      surface: '#eeece6',
      ink: '#1a1917',
      muted: '#5f5c55',
      accent: '#8a3b1c',
      'on-accent': '#ffffff',
    },
    heading: { font: 'serif', bold: true },
    body: 'sans',
  },
  bold: {
    label: 'Cobalt',
    colors: {
      background: '#1f2ac4',
      surface: '#2f3bdc',
      ink: '#ffffff',
      muted: '#cdd1ff',
      accent: '#dcff4a',
      'on-accent': '#14184a',
    },
    heading: { font: 'display', bold: true },
    body: 'sans',
  },
};

/** Sizes on a slide of 1280 by 720. */
export const typeScale = {
  title: 76,
  heading: 46,
  subheading: 30,
  body: 26,
  caption: 17,
} as const;
export type TextRole = keyof typeof typeScale;

export const resolveColor = (color: Color, theme: ThemeName): string =>
  color === 'none' || color.startsWith('#')
    ? color
    : (themes[theme].colors[color as ColorToken] ?? 'none');

export const framePresets = [
  { name: 'Desktop', width: 1440, height: 1024 },
  { name: 'Phone', width: 390, height: 844 },
  { name: 'Square', width: 1080, height: 1080 },
  { name: 'Story', width: 1080, height: 1920 },
  { name: 'A4', width: 794, height: 1123 },
] as const;

export function blankPage(kind: SceneKind, id: string, name?: string): Page {
  const slides = kind === 'slides';
  return {
    id,
    name: name ?? (slides ? 'Slide' : 'Frame 1'),
    width: slides ? 1280 : 1440,
    height: slides ? 720 : 1024,
    background: 'background',
    ...(slides ? {} : { x: 0, y: 0 }),
    items: [],
  };
}
export const blankScene = (kind: SceneKind, theme: ThemeName = 'dark'): Scene => ({
  version: 1,
  kind,
  theme,
  pages: [blankPage(kind, 'p1')],
});

type Row = Record<string, unknown>;
const row = (value: unknown): Row | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Row) : undefined;
const number = (value: unknown, fallback: number, min: number, max: number): number =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value * 100) / 100))
    : fallback;
// Characters that XML refuses would break every file made from the scene.
const text = (value: unknown, max: number): string =>
  typeof value === 'string'
    ? value
        .slice(0, max)
        .replace(/\r\n?/g, '\n')
        .replace(/[\x00-\x08\x0b-\x1f\ud800-\udfff\ufffe\uffff]/gu, '')
    : '';
const one = <T extends string>(value: unknown, all: readonly T[], fallback: T): T =>
  all.includes(value as T) ? (value as T) : fallback;
export function decodeColor(value: unknown, fallback: Color): Color {
  if (typeof value !== 'string') return fallback;
  if (value === 'none' || (colorTokens as readonly string[]).includes(value)) return value;
  const hex = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value)?.[0].toLowerCase();
  if (!hex) return fallback;
  return hex.length === 4 ? '#' + [...hex.slice(1)].map((c) => c + c).join('') : hex;
}
export const isSceneId = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w-]{1,64}$/.test(value);

/** One item with every field checked, or nothing when it cannot be shown. */
/** At least a twentieth of a picture stays in each direction. */
function decodeCrop(value: unknown): ImageItem['crop'] {
  if (!Array.isArray(value)) return undefined;
  const [a, b, c, d] = [0, 1, 2, 3].map((i) => {
    const side: unknown = value[i];
    return typeof side === 'number' && side > 0 ? Math.min(0.95, side) : 0;
  }) as [number, number, number, number];
  const sides: [number, number, number, number] = [a, b, c, d];
  for (const [first, last] of [
    [0, 2],
    [1, 3],
  ] as const) {
    const cut = sides[first] + sides[last];
    if (cut > 0.95) {
      sides[first] *= 0.95 / cut;
      sides[last] *= 0.95 / cut;
    }
  }
  return sides.some(Boolean) ? sides : undefined;
}

export function decodeItem(value: unknown, id?: string): Item | undefined {
  const from = row(value);
  const own = id ?? from?.id;
  if (!from || !isSceneId(own)) return undefined;
  const { far, side } = sceneLimits;
  const { x, y, width, height } = from;
  if (![x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n)))
    return undefined;
  const placed: Placed = {
    id: own,
    x: number(x, 0, -far, far),
    y: number(y, 0, -far, far),
    width: number(width, 1, 1, side),
    height: number(height, 1, 1, side),
    rotation: ((number(from.rotation, 0, -36_000, 36_000) % 360) + 360) % 360,
  };
  const name = text(from.name, sceneLimits.name);
  if (name) placed.name = name;
  const opacity = number(from.opacity, 1, 0, 1);
  if (opacity < 1) placed.opacity = opacity;
  const groups = Array.isArray(from.groups)
    ? [...new Set(from.groups.filter(isSceneId))].slice(0, mostGroupDepth)
    : [];
  if (groups.length) placed.groups = groups;
  if (from.type === 'text') {
    if (typeof from.text !== 'string') return undefined;
    const words = text(from.text, sceneLimits.text);
    const runs = decodeRuns(from.runs, words.length, (value) =>
      value === undefined ? undefined : decodeColor(value, '') || undefined,
    );
    return {
      ...placed,
      type: 'text',
      text: words,
      ...(runs.length ? { runs } : {}),
      font: one(from.font, ['sans', 'display', 'serif', 'mono'], 'sans'),
      size: number(from.size, typeScale.body, 4, 800),
      color: decodeColor(from.color, 'ink'),
      fill: decodeColor(from.fill, 'none'),
      bold: from.bold === true,
      italic: from.italic === true,
      align: one(from.align, ['left', 'center', 'right'], 'left'),
      valign: one(from.valign, ['top', 'middle', 'bottom'], 'top'),
      lineHeight: number(from.lineHeight, 1.25, 0.8, 3),
      bullets: from.bullets === true,
    };
  }
  if (from.type === 'shape') {
    if (!shapeKinds.includes(from.shape as ShapeKind)) return undefined;
    const shape = from.shape as ShapeKind;
    const open = shape === 'line' || shape === 'arrow';
    return {
      ...placed,
      type: 'shape',
      shape,
      fill: decodeColor(from.fill, open ? 'none' : 'surface'),
      stroke: decodeColor(from.stroke, open ? 'ink' : 'none'),
      strokeWidth: number(from.strokeWidth, open ? 3 : 2, 0, 200),
      radius: number(from.radius, 0, 0, side),
    };
  }
  if (from.type === 'table' || from.type === 'chart') {
    const look = {
      font: one(from.font, ['sans', 'display', 'serif', 'mono'], 'sans'),
      size: number(from.size, from.type === 'table' ? 22 : 16, 4, 200),
      color: decodeColor(from.color, 'ink'),
    };
    if (from.type === 'table') {
      const rows = decodeRows(from.rows);
      if (!rows.length) return undefined;
      return {
        ...placed,
        type: 'table',
        rows,
        header: from.header !== false,
        ...look,
        fill: decodeColor(from.fill, 'surface'),
        stroke: decodeColor(from.stroke, 'surface'),
      };
    }
    const data = decodeChartData(from.labels, from.series);
    if (!data) return undefined;
    const chart = one(from.chart, ['bar', 'line'], 'bar');
    return { ...placed, type: 'chart', chart, ...data, ...look };
  }
  if (from.type === 'image' && isSceneId(from.file)) {
    const image: ImageItem = { ...placed, type: 'image', file: from.file };
    if (typeof from.ratio === 'number' && from.ratio > 0 && Number.isFinite(from.ratio))
      image.ratio = Math.min(100, Math.max(0.01, from.ratio));
    if (from.fit === 'fill' || from.fit === 'fit') image.fit = from.fit;
    const crop = decodeCrop(from.crop);
    if (crop) image.crop = crop;
    if (typeof from.radius === 'number' && from.radius > 0)
      image.radius = Math.min(sceneLimits.side, from.radius);
    return image;
  }
  return undefined;
}

/** A scene out of anything. Broken items are dropped, everything is bounded. */
export function decodeScene(value: unknown): Scene {
  const from = row(value);
  if (!from || from.version !== 1 || !Array.isArray(from.pages))
    throw new Error('This file is not a presentation or a canvas.');
  const kind = one(from.kind, ['slides', 'canvas'], 'slides');
  const pageIds = new Set<string>();
  const itemIds = new Set<string>();
  let letters = 0;
  let spare = 0;
  const fresh = (value: unknown, used: Set<string>, prefix: string): string => {
    let id = isSceneId(value) && !used.has(value) ? value : '';
    while (!id) if (!used.has(prefix + ++spare)) id = prefix + spare;
    used.add(id);
    return id;
  };
  const pages: Page[] = [];
  for (const entry of from.pages.slice(0, sceneLimits.pages)) {
    const page = row(entry);
    if (!page) continue;
    const blank = blankPage(kind, fresh(page.id, pageIds, 'p'), `Page ${pages.length + 1}`);
    const items: Item[] = [];
    for (const raw of Array.isArray(page.items) ? page.items.slice(0, sceneLimits.items) : []) {
      if (itemIds.size >= sceneLimits.allItems) break;
      const item = decodeItem(raw, 'x');
      if (!item) continue;
      item.id = fresh(row(raw)!.id, itemIds, 'i');
      if (item.type === 'text') {
        item.text = item.text.slice(0, Math.max(0, sceneLimits.allText - letters));
        letters += item.text.length;
      } else if (item.type === 'table') {
        letters += item.rows.flat().join('').length;
        if (letters > sceneLimits.allText) continue;
      }
      items.push(item);
    }
    const notes = text(page.notes, sceneLimits.notes);
    pages.push({
      ...blank,
      name: text(page.name, sceneLimits.name) || blank.name,
      width: number(page.width, blank.width, 16, sceneLimits.side),
      height: number(page.height, blank.height, 16, sceneLimits.side),
      background: decodeColor(page.background, 'background'),
      ...(notes ? { notes } : {}),
      ...(kind === 'canvas'
        ? {
            x: number(page.x, 0, -sceneLimits.far, sceneLimits.far),
            y: number(page.y, 0, -sceneLimits.far, sceneLimits.far),
          }
        : {}),
      items: tidyGroups(gather(items)),
    });
  }
  if (!pages.length) pages.push(blankPage(kind, 'p1'));
  return {
    version: 1,
    kind,
    theme: one(from.theme, ['dark', 'light', 'bold'], 'dark'),
    pages,
  };
}
export const parseScene = (source: string): Scene => decodeScene(JSON.parse(source));
export const stringifyScene = (scene: Scene): string => JSON.stringify(scene);

/** Every word of a scene, for search and for agents that only read it. */
export const sceneWords = (scene: Scene): string =>
  scene.pages
    .map((page, index) =>
      [
        `[${scene.kind === 'slides' ? 'Slide ' + (index + 1) : page.name}]`,
        ...page.items.flatMap((item) =>
          item.type === 'text' && item.text
            ? [item.text]
            : item.type === 'table'
              ? item.rows.map((row) => row.join(' | '))
              : item.type === 'chart'
                ? item.labels.map(
                    (label, i) => `${label}: ${item.series.map((s) => s.values[i]).join(', ')}`,
                  )
                : [],
        ),
        ...(page.notes ? [`Notes: ${page.notes}`] : []),
      ].join('\n'),
    )
    .join('\n\n');

export function idMaker(scene: Scene): (prefix: 'i' | 'p' | 'g') => string {
  const used = new Set(
    scene.pages.flatMap((page) => [
      page.id,
      ...page.items.flatMap(({ id, groups }) => [id, ...(groups ?? [])]),
    ]),
  );
  let next = 0;
  return (prefix) => {
    while (used.has(prefix + ++next));
    used.add(prefix + next);
    return prefix + next;
  };
}

export const onPage = (scene: Scene, pageId: string, change: (page: Page) => Page): Scene => {
  let same = true;
  const pages = scene.pages.map((page) => {
    if (page.id !== pageId) return page;
    const next = change(page);
    same &&= next === page;
    return next;
  });
  return same ? scene : { ...scene, pages };
};

export function addItems(scene: Scene, pageId: string, items: readonly Item[], at?: number): Scene {
  return onPage(scene, pageId, (page) => {
    const room = sceneLimits.items - page.items.length;
    const added = items.slice(0, Math.max(0, room));
    if (!added.length) return page;
    return { ...page, items: page.items.toSpliced(at ?? page.items.length, 0, ...added) };
  });
}
export type ItemPatch = Partial<Omit<TextItem, 'type' | 'id'>> &
  Partial<Omit<ShapeItem, 'type' | 'id'>> &
  Partial<Omit<ImageItem, 'type' | 'id'>>;

/** Patched items pass the decoder again, so a change cannot break the scene. */
export function changeItems(
  scene: Scene,
  pageId: string,
  patches: ReadonlyMap<string, ItemPatch>,
): Scene {
  return onPage(scene, pageId, (page) => {
    let changed = false;
    const items = page.items.map((item) => {
      const patch = patches.get(item.id);
      const next = patch && decodeItem({ ...item, ...patch }, item.id);
      if (!next) return item;
      changed = true;
      return next;
    });
    return changed ? { ...page, items } : page;
  });
}
export function removeItems(scene: Scene, pageId: string, ids: ReadonlySet<string>): Scene {
  return onPage(scene, pageId, (page) => {
    const items = page.items.filter(({ id }) => !ids.has(id));
    return items.length === page.items.length ? page : { ...page, items: tidyGroups(items) };
  });
}
export type Order = 'front' | 'back' | 'forward' | 'backward';
/** The last item is drawn on top. A group moves as one, inside the groups of `path`. */
export function reorderItems(
  scene: Scene,
  pageId: string,
  ids: ReadonlySet<string>,
  to: Order,
  path: readonly string[] = [],
): Scene {
  return onPage(scene, pageId, (page) => {
    const depth = path.length;
    const within = (item: Item) => path.every((id, i) => item.groups?.[i] === id);
    const inner = page.items.filter(within);
    const parts = units(inner, depth);
    const picked = (unit: Item[]) => unit.some((item) => ids.has(item.id));
    if (to === 'front' || to === 'back') {
      const moved = parts.filter(picked);
      const rest = parts.filter((unit) => !picked(unit));
      parts.splice(
        0,
        parts.length,
        ...(to === 'front' ? [...rest, ...moved] : [...moved, ...rest]),
      );
    } else {
      const step = to === 'forward' ? 1 : -1;
      for (let n = 0; n < parts.length; n++) {
        const index = step === 1 ? parts.length - 1 - n : n;
        const [unit, other] = [parts[index]!, parts[index + step]];
        if (picked(unit) && other && !picked(other)) {
          parts[index] = other;
          parts[index + step] = unit;
        }
      }
    }
    const ordered = parts.flat();
    let next = 0;
    return { ...page, items: page.items.map((item) => (within(item) ? ordered[next++]! : item)) };
  });
}
export function changePage(
  scene: Scene,
  pageId: string,
  patch: Partial<Omit<Page, 'id' | 'items'>>,
): Scene {
  return onPage(scene, pageId, (page) => {
    const next = { ...page, ...patch };
    if (patch.notes === '') delete next.notes;
    return next;
  });
}
export function addPage(scene: Scene, page: Page, at?: number): Scene {
  if (scene.pages.length >= sceneLimits.pages) return scene;
  return { ...scene, pages: scene.pages.toSpliced(at ?? scene.pages.length, 0, page) };
}
export function removePage(scene: Scene, pageId: string): Scene {
  const pages = scene.pages.filter(({ id }) => id !== pageId);
  return pages.length && pages.length < scene.pages.length ? { ...scene, pages } : scene;
}
export function movePage(scene: Scene, pageId: string, to: number): Scene {
  const from = scene.pages.findIndex(({ id }) => id === pageId);
  const at = Math.max(0, Math.min(scene.pages.length - 1, to));
  if (from < 0 || from === at) return scene;
  const pages = scene.pages.toSpliced(from, 1);
  pages.splice(at, 0, scene.pages[from]!);
  return { ...scene, pages };
}
/** A copy of a page with its own ids, right after the original. */
export function copyPage(scene: Scene, pageId: string): { scene: Scene; id: string } {
  const at = scene.pages.findIndex((page) => page.id === pageId);
  const source = scene.pages[at];
  if (!source || scene.pages.length >= sceneLimits.pages) return { scene, id: pageId };
  const next = idMaker(scene);
  const page: Page = {
    ...source,
    id: next('p'),
    items: source.items.map((item) => ({ ...item, id: next('i') })),
    ...(scene.kind === 'canvas'
      ? { name: `${source.name} copy`.slice(0, sceneLimits.name), x: freeFrameX(scene) }
      : {}),
  };
  return { scene: addPage(scene, page, at + 1), id: page.id };
}
/** Right of every frame, where a new one covers nothing. */
export const freeFrameX = (scene: Scene): number =>
  Math.max(...scene.pages.map((page) => (page.x ?? 0) + page.width)) + 80;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
export function turn(x: number, y: number, degrees: number): { x: number; y: number } {
  const angle = (degrees * Math.PI) / 180;
  const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}
/** The upright box around an item, rotation included. */
export function bounds(item: Box & { rotation?: number }): Box {
  if (!item.rotation) return { x: item.x, y: item.y, width: item.width, height: item.height };
  const angle = (item.rotation * Math.PI) / 180;
  const [sin, cos] = [Math.abs(Math.sin(angle)), Math.abs(Math.cos(angle))];
  const width = item.width * cos + item.height * sin;
  const height = item.width * sin + item.height * cos;
  return {
    x: item.x + (item.width - width) / 2,
    y: item.y + (item.height - height) / 2,
    width,
    height,
  };
}
export function around(boxes: readonly Box[]): Box {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const box of boxes) {
    left = Math.min(left, box.x);
    top = Math.min(top, box.y);
    right = Math.max(right, box.x + box.width);
    bottom = Math.max(bottom, box.y + box.height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** The lines something can stick to: edges and middles of the page and of other items. */
/** Turns several items together around a middle, each keeping its place among them. */
export function turnTogether(
  items: readonly Item[],
  angle: number,
  middle: { x: number; y: number },
): Map<string, ItemPatch> {
  // Adding nought turns a minus nought into a plain one.
  const round = (value: number) => Math.round(value * 100) / 100 + 0;
  return new Map(
    items.map((item) => {
      const at = turn(
        item.x + item.width / 2 - middle.x,
        item.y + item.height / 2 - middle.y,
        angle,
      );
      return [
        item.id,
        {
          x: round(middle.x + at.x - item.width / 2),
          y: round(middle.y + at.y - item.height / 2),
          rotation: round((((item.rotation + angle) % 360) + 360) % 360),
        },
      ];
    }),
  );
}

export function snapLines(others: readonly Box[], page: Box): { x: number[]; y: number[] } {
  const x: number[] = [];
  const y: number[] = [];
  for (const box of [page, ...others]) {
    x.push(box.x, box.x + box.width / 2, box.x + box.width);
    y.push(box.y, box.y + box.height / 2, box.y + box.height);
  }
  return { x, y };
}
export function nearest(
  points: readonly number[],
  lines: readonly number[],
  within: number,
): { by: number; at: number } | undefined {
  let best: { by: number; at: number } | undefined;
  let gap = within;
  for (const line of lines)
    for (const point of points) {
      const off = Math.abs(line - point);
      if (off <= gap) {
        gap = off;
        best = { by: line - point, at: line };
      }
    }
  return best;
}
export function snap(
  box: Box,
  lines: { x: readonly number[]; y: readonly number[] },
  within: number,
): { dx: number; dy: number; x?: number; y?: number } {
  const across = nearest([box.x, box.x + box.width / 2, box.x + box.width], lines.x, within);
  const down = nearest([box.y, box.y + box.height / 2, box.y + box.height], lines.y, within);
  return {
    dx: across?.by ?? 0,
    dy: down?.by ?? 0,
    ...(across ? { x: across.at } : {}),
    ...(down ? { y: down.at } : {}),
  };
}

export const alignments = [
  'left',
  'center',
  'right',
  'top',
  'middle',
  'bottom',
  'space-across',
  'space-down',
] as const;
export type Alignment = (typeof alignments)[number];
/**
 * New places for the items. One alone aligns to the page. A group counts as one, seen from inside
 * the groups of `path`.
 */
export function align(
  items: readonly Item[],
  how: Alignment,
  page: Box,
  path: readonly string[] = [],
): Map<string, ItemPatch> {
  const moves = new Map<string, ItemPatch>();
  if (!items.length) return moves;
  const boxes = units(items, path.length).map((unit) => ({
    unit,
    box: around(unit.map(bounds)),
  }));
  const whole = boxes.length === 1 ? page : around(boxes.map(({ box }) => box));
  const move = (unit: Item[], at: 'x' | 'y', by: number) => {
    for (const item of unit) moves.set(item.id, { [at]: item[at] + by });
  };
  if (how === 'space-across' || how === 'space-down') {
    const [at, size] =
      how === 'space-across' ? (['x', 'width'] as const) : (['y', 'height'] as const);
    if (boxes.length < 3) return moves;
    boxes.sort((a, b) => a.box[at] - b.box[at]);
    const gap =
      (whole[size] - boxes.reduce((sum, { box }) => sum + box[size], 0)) / (boxes.length - 1);
    let next = whole[at];
    for (const { unit, box } of boxes) {
      move(unit, at, next - box[at]);
      next += box[size] + gap;
    }
    return moves;
  }
  const across = how === 'left' || how === 'center' || how === 'right';
  const [at, size] = across ? (['x', 'width'] as const) : (['y', 'height'] as const);
  const share = how === 'left' || how === 'top' ? 0 : how === 'right' || how === 'bottom' ? 1 : 0.5;
  for (const { unit, box } of boxes)
    move(unit, at, whole[at] + (whole[size] - box[size]) * share - box[at]);
  return moves;
}

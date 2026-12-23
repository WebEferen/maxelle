/**
 * Tables and charts: kept as their data, drawn as plain texts and shapes, so every place that can
 * draw those can draw these.
 */
import { turnTogether } from './scene.js';
import type { ChartItem, Item, ShapeItem, TableItem, TextItem } from './scene.js';
import { textHeight, type Measure } from './scene-text.js';

export const dataLimits = { rows: 30, columns: 10, cell: 500, labels: 24, series: 4 } as const;

const word = (value: unknown, most: number): string =>
  typeof value === 'string' ? value.slice(0, most) : typeof value === 'number' ? String(value) : '';

export function decodeRows(value: unknown): string[][] {
  if (!Array.isArray(value)) return [];
  const rows = value
    .slice(0, dataLimits.rows)
    .map((row) =>
      (Array.isArray(row) ? row : [])
        .slice(0, dataLimits.columns)
        .map((cell) => word(cell, dataLimits.cell)),
    );
  const columns = Math.max(0, ...rows.map((row) => row.length));
  // Every row is as long as the longest.
  return columns ? rows.map((row) => [...row, ...Array(columns - row.length).fill('')]) : [];
}

export function decodeChartData(
  labels: unknown,
  series: unknown,
): Pick<ChartItem, 'labels' | 'series'> | undefined {
  if (!Array.isArray(labels) || !Array.isArray(series)) return undefined;
  const names = labels.slice(0, dataLimits.labels).map((label) => word(label, 100));
  const found = series.slice(0, dataLimits.series).flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { name, values } = entry as Record<string, unknown>;
    if (!Array.isArray(values)) return [];
    const numbers = names.map((_, i) => {
      const value: unknown = values[i];
      return typeof value === 'number' && Number.isFinite(value)
        ? Math.max(-1e12, Math.min(1e12, value))
        : 0;
    });
    return [{ name: word(name, 100), values: numbers }];
  });
  return names.length && found.length ? { labels: names, series: found } : undefined;
}

/** Rows as they are typed or pasted: cells apart by tabs, or else by upright bars. */
export const parseRows = (source: string): string[][] =>
  decodeRows(
    source
      .split('\n')
      .filter((line) => line.trim())
      .map((line) =>
        (line.includes('\t') ? line.split('\t') : line.split('|')).map((cell) => cell.trim()),
      ),
  );
export const formatRows = (rows: readonly (readonly string[])[]): string =>
  rows.map((row) => row.map((cell) => cell.replace(/[|\t\n]/g, ' ')).join(' | ')).join('\n');

const numeric = (cell: string): number | undefined => {
  const plain = cell.replace(/\s/g, '').replace(/^(-?\d+),(\d+)$/, '$1.$2');
  return plain && Number.isFinite(Number(plain)) ? Number(plain) : undefined;
};

/** A first row that begins empty, or is not all numbers, names the series. */
export function chartFromRows(rows: string[][]): Pick<ChartItem, 'labels' | 'series'> | undefined {
  const [first, ...rest] = rows;
  if (!first || first.length < 2) return undefined;
  const named = !first[0] || first.slice(1).some((cell) => numeric(cell) === undefined);
  const body = named ? rest : rows;
  return decodeChartData(
    body.map((row) => row[0]!),
    first.slice(1).map((name, i) => ({
      name: named ? name : '',
      values: body.map((row) => numeric(row[i + 1]!) ?? 0),
    })),
  );
}
export function chartRows({ labels, series }: Pick<ChartItem, 'labels' | 'series'>): string[][] {
  const rows = labels.map((label, i) => [label, ...series.map((s) => String(s.values[i] ?? 0))]);
  return series.some((s) => s.name) ? [['', ...series.map((s) => s.name)], ...rows] : rows;
}

const seriesColors = ['accent', 'muted', '#2a9d8f', '#e9a23b'];

/** A round number of steps that covers the values and nought. */
function scaleOf(values: number[]): { low: number; high: number; step: number } {
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const rough = (high - low || 1) / 4;
  const ten = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].find((n) => n * ten >= rough)! * ten;
  return { low: Math.floor(low / step) * step, high: Math.ceil((high || 1) / step) * step, step };
}
const tidy = (value: number): string => String(Math.round(value * 1000) / 1000);

type Make = {
  text(value: string, x: number, y: number, w: number, h: number, extra?: Partial<TextItem>): void;
  shape(x: number, y: number, w: number, h: number, extra?: Partial<ShapeItem>): void;
};

function tableParts(item: TableItem, measure: Measure, make: Make, cell: (v: string) => TextItem) {
  const { rows, width, height } = item;
  const columns = rows[0]?.length ?? 0;
  if (!columns) return;
  const wide = width / columns;
  const pad = item.size * 0.4;
  const room = Math.max(1, wide - 2 * pad);
  // The letters get smaller until all rows fit.
  let size = item.size;
  let heights: number[];
  for (;;) {
    heights = rows.map((row) =>
      Math.max(
        ...row.map((value) => textHeight({ ...cell(value), size, width: room }, measure) + pad),
      ),
    );
    if (heights.reduce((a, b) => a + b, 0) <= height || size <= 8) break;
    size = Math.max(8, Math.floor(size * 0.92));
  }
  const needed = heights.reduce((a, b) => a + b, 0);
  const spare = (height - needed) / rows.length;
  let y = 0;
  rows.forEach((row, r) => {
    const tall = heights[r]! + spare;
    const head = item.header && r === 0;
    if (head) make.shape(0, y, width, tall, { fill: item.fill });
    row.forEach((value, c) => {
      if (value)
        make.text(value, c * wide + pad, y, room, tall, {
          size,
          bold: head,
          fill: 'none',
          valign: 'middle',
        });
    });
    y += tall;
    if (item.stroke !== 'none')
      make.shape(0, y - 1, width, Math.max(1, size / 18), { fill: item.stroke });
  });
}

function chartParts(item: ChartItem, measure: Measure, make: Make) {
  const { width, height, size, labels, series } = item;
  const line = size * 1.5;
  const legend = series.some((s) => s.name) ? line * 1.4 : 0;
  if (legend) {
    let x = 0;
    series.forEach((s, i) => {
      const wide = measure(s.name, item.font, size, false, false);
      make.shape(x, legend / 2 - size * 0.55, size * 0.7, size * 0.7, {
        fill: seriesColors[i]!,
      });
      make.text(s.name, x + size, 0, wide + 4, legend, { valign: 'middle' });
      x += wide + size * 2.4;
    });
  }
  const { low, high, step } = scaleOf(series.flatMap((s) => s.values));
  const ticks = Array.from(
    { length: Math.round((high - low) / step) + 1 },
    (_, i) => low + i * step,
  );
  const axis =
    Math.max(...ticks.map((t) => measure(tidy(t), item.font, size, false, false))) + size * 0.6;
  const top = legend + line / 2;
  const bottom = Math.max(top + 1, height - line);
  const y = (value: number) => bottom - ((value - low) / (high - low)) * (bottom - top);
  for (const tick of ticks) {
    make.shape(axis, y(tick) - 0.5, width - axis, 1, { fill: 'muted', opacity: tick ? 0.25 : 0.8 });
    make.text(tidy(tick), 0, y(tick) - line / 2, axis - size * 0.4, line, {
      align: 'right',
      color: 'muted',
      valign: 'middle',
    });
  }
  const slot = (width - axis) / labels.length;
  // Long names are left out in turn rather than written over each other.
  const widest = Math.max(...labels.map((l) => measure(l, item.font, size, false, false)));
  const every = Math.max(1, Math.ceil((widest + size * 0.5) / slot));
  labels.forEach((label, i) => {
    if (i % every === 0)
      make.text(label, axis + i * slot, bottom, slot * every, line, {
        align: every > 1 ? 'left' : 'center',
        color: 'muted',
        valign: 'middle',
      });
  });
  const values = labels.length * series.length <= 12;
  const mark = (value: number, x: number, wide: number) => {
    if (values)
      make.text(tidy(value), x - wide, y(value) - (value < 0 ? 0 : line), wide * 3, line, {
        align: 'center',
        valign: 'middle',
      });
  };
  if (item.chart === 'bar') {
    const bar = (slot * 0.7) / series.length;
    series.forEach((s, j) =>
      s.values.forEach((value, i) => {
        const x = axis + i * slot + slot * 0.15 + j * bar;
        const [a, b] = [y(Math.max(0, value)), y(Math.min(0, value))];
        make.shape(x, a, bar * 0.9, Math.max(1, b - a), { fill: seriesColors[j]! });
        mark(value, x, bar * 0.9);
      }),
    );
    return;
  }
  series.forEach((s, j) => {
    const at = s.values.map((value, i) => ({ x: axis + (i + 0.5) * slot, y: y(value) }));
    const thick = Math.max(2, size / 6);
    at.slice(1).forEach((to, i) => {
      const from = at[i]!;
      const length = Math.hypot(to.x - from.x, to.y - from.y);
      make.shape((from.x + to.x - length) / 2, (from.y + to.y) / 2 - thick, length, thick * 2, {
        shape: 'line',
        fill: 'none',
        stroke: seriesColors[j]!,
        strokeWidth: thick,
        rotation: ((Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI + 360) % 360,
      });
    });
    at.forEach((point, i) => {
      const dot = thick * 2.6;
      make.shape(point.x - dot / 2, point.y - dot / 2, dot, dot, {
        shape: 'ellipse',
        fill: seriesColors[j]!,
      });
      mark(s.values[i]!, point.x - slot / 4, slot / 2);
    });
  });
}

/** The texts and shapes a table or a chart is made of, in its own places. */
export function dataParts(item: TableItem | ChartItem, measure: Measure): Item[] {
  const parts: Item[] = [];
  const cell = (value: string): TextItem => ({
    id: `${item.id}-${parts.length}`,
    type: 'text',
    text: value,
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    rotation: 0,
    font: item.font,
    size: item.size,
    color: item.color,
    fill: 'none',
    bold: false,
    italic: false,
    align: 'left',
    valign: 'top',
    lineHeight: 1.25,
    bullets: false,
  });
  const make: Make = {
    text: (value, x, y, width, height, extra) =>
      parts.push({ ...cell(value), x, y, width, height, ...extra }),
    shape: (x, y, width, height, extra) =>
      parts.push({
        id: `${item.id}-${parts.length}`,
        type: 'shape',
        shape: 'rect',
        x,
        y,
        width,
        height,
        rotation: 0,
        fill: 'none',
        stroke: 'none',
        strokeWidth: 0,
        radius: 0,
        ...extra,
      }),
  };
  if (item.type === 'table') tableParts(item, measure, make, cell);
  else chartParts(item, measure, make);
  return parts;
}

/** The parts where they lie on the page, turned with their item. */
export function placedParts(item: TableItem | ChartItem, measure: Measure): Item[] {
  const parts = dataParts(item, measure).map((part) => ({
    ...part,
    x: part.x + item.x,
    y: part.y + item.y,
    ...(item.opacity === undefined ? {} : { opacity: item.opacity * (part.opacity ?? 1) }),
  }));
  if (!item.rotation) return parts;
  const middle = { x: item.x + item.width / 2, y: item.y + item.height / 2 };
  const turns = turnTogether(parts, item.rotation, middle);
  return parts.map((part) => ({ ...part, ...turns.get(part.id) }) as Item);
}

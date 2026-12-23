/** A handful of page layouts, for people and for agents. Their text always fits. */
import {
  themes,
  type ChartItem,
  typeScale,
  type Item,
  type Page,
  type TextItem,
  type TextRole,
  type ThemeName,
} from './scene.js';
import { parseMarks } from './scene-runs.js';
import { fitText, roughMeasure, textHeight, type Measure } from './scene-text.js';

export const layouts = {
  title: 'Title',
  section: 'Section',
  bullets: 'Title and list',
  'two-columns': 'Two columns',
  quote: 'Quote',
  picture: 'Title and picture',
  steps: 'Numbered steps',
  comparison: 'Comparison',
  number: 'Big number',
  table: 'Title and table',
  chart: 'Title and chart',
  blank: 'Blank',
} as const;
export type LayoutName = keyof typeof layouts;

export interface LayoutContent {
  title?: string;
  subtitle?: string;
  text?: string;
  bullets?: readonly string[];
  left?: string;
  right?: string;
  /** The figure of the big number. */
  number?: string;
  rows?: string[][];
  chart?: Pick<ChartItem, 'chart' | 'labels' | 'series'>;
  /** A file kept with the document, and its shape. */
  image?: { file: string; ratio: number };
}

/** A text item dressed for its place in the type scale of a theme. */
export function roleText(
  role: TextRole,
  theme: ThemeName,
  scale: number,
  place: Pick<TextItem, 'id' | 'text' | 'x' | 'y' | 'width' | 'height'> & Partial<TextItem>,
): TextItem {
  const look = themes[theme];
  const head = role === 'title' || role === 'heading' || role === 'subheading';
  return {
    type: 'text',
    rotation: 0,
    font: head ? look.heading.font : look.body,
    size: Math.max(8, Math.round(typeScale[role] * scale)),
    color: role === 'caption' ? 'muted' : 'ink',
    fill: 'none',
    bold: head && look.heading.bold,
    italic: false,
    align: 'left',
    valign: 'top',
    lineHeight: head ? 1.1 : 1.35,
    bullets: false,
    ...place,
  };
}

export function layoutItems(
  name: LayoutName,
  content: LayoutContent,
  page: Pick<Page, 'width' | 'height'>,
  theme: ThemeName,
  nextId: () => string,
  measure: Measure = roughMeasure,
): Item[] {
  const scale = Math.min(page.width / 1280, page.height / 720);
  const margin = Math.round(96 * scale);
  const wide = page.width - 2 * margin;
  const items: Item[] = [];
  const at = (y: number) => Math.round(y * page.height);
  const put = (
    role: TextRole,
    text: string,
    box: { x?: number; y: number; width?: number; height: number },
    extra: Partial<TextItem> = {},
  ) => {
    const item = roleText(role, theme, scale, {
      id: nextId(),
      text,
      x: box.x ?? margin,
      y: box.y,
      width: box.width ?? wide,
      height: box.height,
      ...extra,
    });
    const marked = parseMarks(item.text);
    items.push(
      fitText(
        { ...item, text: marked.text, ...(marked.runs.length ? { runs: marked.runs } : {}) },
        measure,
      ),
    );
  };
  /** Right under the words of the text before, whose box is drawn in around them. */
  const follow = (gap: number, height: number) => {
    const last = items.at(-1) as TextItem;
    last.height = textHeight(last, measure);
    return { y: last.y + last.height + at(gap), height: at(height) };
  };
  const rule = (x: number, y: number) =>
    items.push({
      type: 'shape',
      shape: 'rect',
      id: nextId(),
      x,
      y,
      width: Math.round(72 * scale),
      height: Math.max(2, Math.round(6 * scale)),
      rotation: 0,
      fill: 'accent',
      stroke: 'none',
      strokeWidth: 0,
      radius: 0,
    });
  const heading = () =>
    put(
      'heading',
      content.title ?? 'Title',
      { y: at(0.11), height: at(0.14) },
      { valign: 'bottom' },
    );
  const list = content.bullets?.join('\n') ?? content.text ?? '';
  if (name === 'title') {
    rule(margin, at(0.3));
    put('title', content.title ?? 'Title', { y: at(0.35), height: at(0.28) });
    put('subheading', content.subtitle ?? content.text ?? 'Subtitle', follow(0.04, 0.14), {
      bold: false,
      color: 'muted',
    });
  } else if (name === 'section') {
    put(
      'title',
      content.title ?? 'Section',
      { y: at(0.25), height: at(0.35) },
      { valign: 'bottom' },
    );
    rule(margin, at(0.65));
    if (content.subtitle)
      put(
        'subheading',
        content.subtitle,
        { y: at(0.7), height: at(0.12) },
        { bold: false, color: 'muted' },
      );
  } else if (name === 'bullets') {
    heading();
    put('body', list || 'First point', { y: at(0.32), height: at(0.56) }, { bullets: true });
  } else if (name === 'two-columns') {
    heading();
    const half = Math.round((wide - 56 * scale) / 2);
    put('body', content.left ?? 'Left column', { y: at(0.32), width: half, height: at(0.56) });
    put('body', content.right ?? 'Right column', {
      x: page.width - margin - half,
      y: at(0.32),
      width: half,
      height: at(0.56),
    });
  } else if (name === 'quote') {
    rule(margin, at(0.24));
    put(
      'heading',
      content.text ?? content.title ?? 'A quote',
      { y: at(0.3), height: at(0.4) },
      { bold: false },
    );
    if (content.subtitle) put('caption', content.subtitle, follow(0.04, 0.08));
  } else if (name === 'steps') {
    heading();
    const steps = (content.bullets ?? ['First step', 'Second step', 'Third step']).slice(0, 5);
    const each = Math.min(0.56 / steps.length, 0.16);
    const round = Math.round(52 * scale);
    steps.forEach((step, i) => {
      const y = at(0.32 + i * each);
      items.push({
        type: 'shape',
        shape: 'ellipse',
        id: nextId(),
        x: margin,
        y,
        width: round,
        height: round,
        rotation: 0,
        fill: 'accent',
        stroke: 'none',
        strokeWidth: 0,
        radius: 0,
      });
      const figure = { x: margin, y, width: round, height: round };
      const middle = { align: 'center', valign: 'middle' } as const;
      put('body', String(i + 1), figure, { color: 'on-accent', bold: true, ...middle });
      const words = { x: margin + round + Math.round(24 * scale), y, height: at(each) - 8 };
      put('body', step, { ...words, width: page.width - margin - words.x }, { valign: 'middle' });
      // Fitted to its share of the slide, then drawn in to sit level with the number.
      const said = items.at(-1) as TextItem;
      said.height = Math.max(round, textHeight(said, measure));
    });
  } else if (name === 'comparison') {
    heading();
    const gap = Math.round(40 * scale);
    const half = Math.round((wide - gap) / 2);
    const side = (x: number, value: string) => {
      items.push({
        type: 'shape',
        shape: 'rect',
        id: nextId(),
        x,
        y: at(0.32),
        width: half,
        height: at(0.56),
        rotation: 0,
        fill: 'surface',
        stroke: 'none',
        strokeWidth: 0,
        radius: Math.round(12 * scale),
      });
      // The first line names the side.
      const [head = '', ...rest] = value.split('\n');
      const inner = Math.round(32 * scale);
      const box = { x: x + inner, width: half - 2 * inner };
      put('subheading', head, { ...box, y: at(0.36), height: at(0.09) });
      if (rest.length)
        put('body', rest.join('\n'), { ...box, y: at(0.48), height: at(0.36) }, { bullets: true });
    };
    side(margin, content.left ?? 'Before\nWhat it was like');
    side(page.width - margin - half, content.right ?? 'After\nWhat it is like now');
  } else if (name === 'number') {
    if (content.title !== undefined) heading();
    const middle = { align: 'center', valign: 'bottom' } as const;
    const big = Math.max(8, Math.round(180 * scale));
    put(
      'title',
      content.number ?? '42%',
      { y: at(0.28), height: at(0.36) },
      { ...middle, size: big, color: 'accent' },
    );
    put(
      'subheading',
      content.text ?? content.subtitle ?? 'What the number counts',
      { y: at(0.67), height: at(0.16) },
      { align: 'center', color: 'muted', bold: false },
    );
  } else if (name === 'table' || name === 'chart') {
    heading();
    const look = {
      id: nextId(),
      x: margin,
      y: at(0.32),
      width: wide,
      height: at(0.56),
      rotation: 0,
      font: themes[theme].body,
      color: 'ink',
    };
    if (name === 'table') {
      const rows = content.rows?.length
        ? content.rows
        : [
            ['Item', 'Owner', 'When'],
            ['First', 'Ana', 'May'],
            ['Second', 'Ben', 'June'],
          ];
      items.push({
        ...look,
        type: 'table',
        rows,
        header: true,
        size: Math.max(8, Math.round(24 * scale)),
        fill: 'surface',
        stroke: 'surface',
      });
    } else
      items.push({
        ...look,
        type: 'chart',
        ...(content.chart ?? {
          chart: 'bar',
          labels: ['Q1', 'Q2', 'Q3', 'Q4'],
          series: [{ name: '', values: [12, 18, 15, 24] }],
        }),
        size: Math.max(8, Math.round(18 * scale)),
      });
  } else if (name === 'picture') {
    heading();
    const half = Math.round((wide - 56 * scale) / 2);
    put(
      'body',
      list || 'What the picture shows',
      { y: at(0.32), width: half, height: at(0.56) },
      { bullets: !!content.bullets },
    );
    const box = { x: page.width - margin - half, y: at(0.32), width: half, height: at(0.56) };
    if (content.image) {
      const height = Math.min(box.height, box.width / content.image.ratio);
      const width = height * content.image.ratio;
      items.push({
        type: 'image',
        id: nextId(),
        file: content.image.file,
        ratio: content.image.ratio,
        fit: 'fill',
        x: box.x + (box.width - width) / 2,
        y: box.y,
        width,
        height,
        rotation: 0,
      });
    } else
      items.push({
        type: 'shape',
        shape: 'rect',
        id: nextId(),
        ...box,
        rotation: 0,
        fill: 'surface',
        stroke: 'none',
        strokeWidth: 0,
        radius: Math.round(12 * scale),
      });
  }
  return items;
}

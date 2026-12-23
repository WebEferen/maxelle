/** Wrapping and fitting text, the same for the screen, the pictures and the agents. */
import type { FontName, TextItem } from './scene.js';

export type Measure = (
  text: string,
  font: FontName,
  size: number,
  bold: boolean,
  italic: boolean,
) => number;

/** Good enough where no font can be asked. It errs on the wide side. */
export const roughMeasure: Measure = (text, font, size, bold) => {
  if (font === 'mono') return text.length * size * 0.6;
  let units = 0;
  for (const sign of text)
    units += /[ .,:;'!|ijlI]/.test(sign)
      ? 0.27
      : /[mwMW@]/.test(sign)
        ? 0.85
        : /[A-Z]/.test(sign)
          ? 0.64
          : sign > '\u2e80'
            ? 1
            : 0.52;
  return units * size * (bold ? 1.06 : 1) * (font === 'display' ? 1.12 : 1);
};

export const textPadding = (item: Pick<TextItem, 'fill' | 'size'>): number =>
  item.fill === 'none' ? 0 : Math.round(item.size * 0.5);
export const bulletIndent = (size: number): number => size * 1.1;

/** A stretch of a line drawn in one style. */
export interface TextSpan {
  text: string;
  /** From the left of the line. */
  x: number;
  width: number;
  /** Where it begins in the text of the item. */
  start: number;
  bold: boolean;
  italic: boolean;
  size: number;
  color: string;
  link?: string;
}
export interface TextLine {
  text: string;
  /** Set on the first line of a paragraph of a list. */
  bullet: boolean;
  width: number;
  /** The largest letters of the line, which give its height. */
  size: number;
  spans: TextSpan[];
}

/** The stretches of one style between two places of the text. */
export function textSpans(
  item: TextItem,
  from: number,
  to: number,
): Omit<TextSpan, 'x' | 'width'>[] {
  const base = { bold: item.bold, italic: item.italic, size: item.size, color: item.color };
  const spans: Omit<TextSpan, 'x' | 'width'>[] = [];
  let at = from;
  const add = (end: number, style: object) => {
    if (end > at) spans.push({ ...base, ...style, text: item.text.slice(at, end), start: at });
    at = Math.max(at, end);
  };
  for (const { start, end, ...style } of item.runs ?? []) {
    if (end <= at || start >= to) continue;
    add(Math.min(start, to), {});
    add(Math.min(end, to), style);
  }
  add(to, {});
  return spans;
}

export function wrapText(item: TextItem, measure: Measure): TextLine[] {
  const indent = item.bullets ? bulletIndent(item.size) : 0;
  const room = Math.max(1, item.width - 2 * textPadding(item) - indent);
  const width = item.runs
    ? (from: number, to: number) =>
        textSpans(item, from, to).reduce(
          (sum, s) => sum + measure(s.text, item.font, s.size, s.bold, s.italic),
          0,
        )
    : (from: number, to: number) =>
        measure(item.text.slice(from, to), item.font, item.size, item.bold, item.italic);
  const trimmed = (from: number, to: number) => from + item.text.slice(from, to).trimEnd().length;
  const lines: TextLine[] = [];
  let base = 0;
  for (const paragraph of item.text.split('\n')) {
    let [from, to] = [base, base];
    let first = true;
    const push = () => {
      const end = trimmed(from, to);
      let x = 0;
      // Without runs the line is one stretch, and one measuring does for both.
      const whole = item.runs ? undefined : width(from, end);
      const spans = textSpans(item, from, end).map((span) => {
        const wide = whole ?? measure(span.text, item.font, span.size, span.bold, span.italic);
        x += wide;
        return { ...span, x: x - wide, width: wide };
      });
      lines.push({
        text: item.text.slice(from, end),
        bullet: first && item.bullets && !!paragraph,
        width: whole ?? x,
        size: spans.length ? Math.max(...spans.map((span) => span.size)) : item.size,
        spans,
      });
      first = false;
      from = to;
    };
    for (const word of paragraph.split(/(?<= )/)) {
      const next = to + word.length;
      if (width(from, trimmed(from, next)) <= room) {
        to = next;
        continue;
      }
      if (to > from) push();
      // A word longer than the box is cut where the box ends.
      while (width(from, trimmed(from, next)) > room) {
        const signs = Array.from(item.text.slice(from, next));
        let fits = 1;
        let over = signs.length;
        while (over - fits > 1) {
          const half = (fits + over) >> 1;
          if (width(from, from + signs.slice(0, half).join('').length) <= room) fits = half;
          else over = half;
        }
        to = from + signs.slice(0, fits).join('').length;
        push();
      }
      to = next;
    }
    push();
    base += paragraph.length + 1;
  }
  return lines;
}

export const linesHeight = (item: TextItem, lines: readonly TextLine[]): number =>
  lines.reduce((sum, line) => sum + line.size * item.lineHeight, 0);

export const textHeight = (item: TextItem, measure: Measure): number =>
  Math.ceil(linesHeight(item, wrapText(item, measure)) + 2 * textPadding(item));

/** The same text with every size scaled, the parts with the whole. */
const sized = (item: TextItem, size: number): TextItem => ({
  ...item,
  size,
  ...(item.runs
    ? {
        runs: item.runs.map((run) =>
          run.size ? { ...run, size: Math.max(4, Math.round((run.size * size) / item.size)) } : run,
        ),
      }
    : {}),
});

/**
 * Text that does not fit gets smaller, down to two thirds of its size, and only then its box grows.
 */
export function fitText(
  item: TextItem,
  measure: Measure,
  least = Math.max(12, Math.round(item.size * 0.66)),
): TextItem {
  let next = item;
  let needed = textHeight(next, measure);
  while (needed > next.height && next.size > least) {
    next = sized(next, Math.max(least, Math.floor(next.size * 0.94)));
    needed = textHeight(next, measure);
  }
  return needed > next.height ? { ...next, height: needed } : next;
}

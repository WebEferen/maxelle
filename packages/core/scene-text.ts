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

export interface TextLine {
  text: string;
  /** Set on the first line of a paragraph of a list. */
  bullet: boolean;
  width: number;
}

export function wrapText(item: TextItem, measure: Measure): TextLine[] {
  const indent = item.bullets ? bulletIndent(item.size) : 0;
  const room = Math.max(1, item.width - 2 * textPadding(item) - indent);
  const width = (value: string) => measure(value, item.font, item.size, item.bold, item.italic);
  const lines: TextLine[] = [];
  for (const paragraph of item.text.split('\n')) {
    let line = '';
    let first = true;
    const push = () => {
      lines.push({ text: line, bullet: first && item.bullets && !!paragraph, width: width(line) });
      first = false;
      line = '';
    };
    for (const word of paragraph.split(/(?<= )/)) {
      if (width((line + word).trimEnd()) <= room) {
        line += word;
        continue;
      }
      if (line) push();
      // A word longer than the box is cut where the box ends.
      let rest = word;
      while (width(rest.trimEnd()) > room) {
        const signs = Array.from(rest);
        let fits = 1;
        let over = signs.length;
        while (over - fits > 1) {
          const half = (fits + over) >> 1;
          if (width(signs.slice(0, half).join('')) <= room) fits = half;
          else over = half;
        }
        line = signs.slice(0, fits).join('');
        rest = signs.slice(fits).join('');
        push();
      }
      line = rest;
    }
    push();
  }
  for (const line of lines) {
    const kept = line.text.trimEnd();
    if (kept !== line.text) {
      line.text = kept;
      line.width = width(kept);
    }
  }
  return lines;
}

export const textHeight = (item: TextItem, measure: Measure): number =>
  Math.ceil(wrapText(item, measure).length * item.size * item.lineHeight + 2 * textPadding(item));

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
    next = { ...next, size: Math.max(least, Math.floor(next.size * 0.94)) };
    needed = textHeight(next, measure);
  }
  return needed > next.height ? { ...next, height: needed } : next;
}

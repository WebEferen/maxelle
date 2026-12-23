/** A page as SVG, used by the editor, the cards and the exports alike. */
import { resolveColor, type FontName, type Item, type Page, type ThemeName } from './scene.js';
import { bulletIndent, linesHeight, textPadding, wrapText, type Measure } from './scene-text.js';

export interface FontFace {
  /** The name the app loads the files under. */
  family: string;
  /** Metric twins that other programs have, so lines break in the same places. */
  office: string;
  fallback: string;
  files: string;
  ending: 'ttf' | 'otf';
}
export const fonts: Readonly<Record<FontName, FontFace>> = {
  sans: {
    family: 'Scene Sans',
    office: 'Calibri',
    fallback: 'sans-serif',
    files: 'Carlito',
    ending: 'ttf',
  },
  display: {
    family: 'Scene Display',
    office: 'Century Gothic',
    fallback: 'sans-serif',
    files: 'TeXGyreAdventor',
    ending: 'otf',
  },
  serif: {
    family: 'Scene Serif',
    office: 'Cambria',
    fallback: 'serif',
    files: 'Caladea',
    ending: 'ttf',
  },
  mono: {
    family: 'Scene Mono',
    office: 'Courier New',
    fallback: 'monospace',
    files: 'LiberationMono',
    ending: 'ttf',
  },
};

export const xml = (value: string): string =>
  value.replace(/[&<>"']/g, (sign) => `&#${sign.charCodeAt(0)};`);
const n = (value: number): number => Math.round(value * 100) / 100;

export interface SvgOptions {
  theme: ThemeName;
  measure: Measure;
  /** Data URLs of the images, by file id. */
  images?: ReadonlyMap<string, string>;
  /** Links that can be followed, for files that leave the app. */
  links?: boolean;
}

/** What an item draws, with its own left top corner at zero. */
export function itemBody(item: Item, { theme, measure, images, links }: SvgOptions): string {
  const color = (value: string) => resolveColor(value, theme);
  const { width: w, height: h } = item;
  if (item.type === 'image') {
    const data = images?.get(item.file);
    return data
      ? `<image href="${xml(data)}" width="${n(w)}" height="${n(h)}" preserveAspectRatio="none"/>`
      : `<rect width="${n(w)}" height="${n(h)}" fill="#808080" fill-opacity="0.22"/>` +
          `<path d="M${n(w * 0.3)} ${n(h * 0.65)}L${n(w * 0.45)} ${n(h * 0.45)}L${n(w * 0.55)} ${n(h * 0.55)}L${n(w * 0.62)} ${n(h * 0.48)}L${n(w * 0.72)} ${n(h * 0.65)}Z" fill="#808080" fill-opacity="0.6"/>`;
  }
  if (item.type === 'shape') {
    const stroke =
      item.stroke === 'none' || !item.strokeWidth
        ? ''
        : ` stroke="${color(item.stroke)}" stroke-width="${n(item.strokeWidth)}"`;
    const paint = `fill="${color(item.fill)}"${stroke}`;
    if (item.shape === 'rect')
      return `<rect width="${n(w)}" height="${n(h)}" rx="${n(Math.min(item.radius, w / 2, h / 2))}" ${paint}/>`;
    if (item.shape === 'ellipse')
      return `<ellipse cx="${n(w / 2)}" cy="${n(h / 2)}" rx="${n(w / 2)}" ry="${n(h / 2)}" ${paint}/>`;
    const middle = n(h / 2);
    const head = item.shape === 'arrow' ? Math.min(w, Math.max(10, item.strokeWidth * 4)) : 0;
    const line = `<path d="M0 ${middle}L${n(w - head * 0.8)} ${middle}" fill="none"${stroke}/>`;
    return head
      ? line +
          `<path d="M${n(w)} ${middle}L${n(w - head)} ${n(h / 2 - head / 2)}L${n(w - head)} ${n(h / 2 + head / 2)}Z" fill="${color(item.stroke)}"/>`
      : line;
  }
  const pad = textPadding(item);
  const indent = item.bullets ? bulletIndent(item.size) : 0;
  const lines = wrapText(item, measure);
  const spare = h - 2 * pad - linesHeight(item, lines);
  let top = pad + (item.valign === 'middle' ? spare / 2 : item.valign === 'bottom' ? spare : 0);
  const face = fonts[item.font];
  const room = w - 2 * pad - indent;
  const body =
    item.fill === 'none'
      ? ''
      : `<rect width="${n(w)}" height="${n(h)}" rx="${n(Math.min(item.size * 0.35, h / 2))}" fill="${color(item.fill)}"/>`;
  let words = '';
  for (const line of lines) {
    const step = line.size * item.lineHeight;
    const y = n(top + (step - line.size) / 2 + line.size * 0.8);
    top += step;
    const share = item.align === 'center' ? 0.5 : item.align === 'right' ? 1 : 0;
    const x = pad + indent + (room - line.width) * share;
    if (line.bullet)
      words += `<text x="${n(x - indent + item.size * 0.15)}" y="${y}">\u2022</text>`;
    for (const span of line.spans) {
      if (!span.text) continue;
      const own =
        (span.size === item.size ? '' : ` font-size="${n(span.size)}"`) +
        (span.bold === item.bold ? '' : ` font-weight="${span.bold ? 'bold' : 'normal'}"`) +
        (span.italic === item.italic ? '' : ` font-style="${span.italic ? 'italic' : 'normal'}"`) +
        (span.color === item.color ? '' : ` fill="${color(span.color)}"`);
      let drawn = `<text x="${n(x + span.x)}" y="${y}"${own}>${xml(span.text)}</text>`;
      if (span.link) {
        drawn += `<rect x="${n(x + span.x)}" y="${n(y + span.size * 0.1)}" width="${n(span.width)}" height="${n(Math.max(1, span.size * 0.06))}" fill="${color(span.color)}"/>`;
        if (links) drawn = `<a href="${xml(span.link)}">${drawn}</a>`;
      }
      words += drawn;
    }
  }
  return (
    body +
    `<g font-family="'${face.family}', '${face.office}', ${face.fallback}" font-size="${n(item.size)}" font-weight="${item.bold ? 'bold' : 'normal'}" font-style="${item.italic ? 'italic' : 'normal'}" fill="${color(item.color)}" xml:space="preserve" style="white-space:pre">${words}</g>`
  );
}

export const itemTransform = (item: Item): string =>
  `translate(${n(item.x)} ${n(item.y)})` +
  (item.rotation ? ` rotate(${n(item.rotation)} ${n(item.width / 2)} ${n(item.height / 2)})` : '');

export const itemSvg = (item: Item, options: SvgOptions): string =>
  `<g transform="${itemTransform(item)}"${item.opacity === undefined ? '' : ` opacity="${item.opacity}"`}>${itemBody(item, options)}</g>`;

export function pageSvg(page: Page, options: SvgOptions, style = ''): string {
  const { width, height } = page;
  const background = resolveColor(page.background, options.theme);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n(width)}" height="${n(height)}" viewBox="0 0 ${n(width)} ${n(height)}">` +
    (style ? `<style>${style}</style>` : '') +
    (background === 'none'
      ? ''
      : `<rect width="${n(width)}" height="${n(height)}" fill="${background}"/>`) +
    page.items.map((item) => itemSvg(item, options)).join('') +
    '</svg>'
  );
}

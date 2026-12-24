// Turns what a browser has laid out into PDF pages with real text. Loaded only when exporting.
import pdfMake from 'pdfmake/build/pdfmake.js';
import { staticPage } from './web-frame.js';

export interface PdfPage {
  /** In CSS pixels of the drawing. */
  width: number;
  height: number;
  svg: string;
}

export interface Drawn {
  /** Layer of stacking, then the order in the document. */
  layer: number;
  top: number;
  bottom: number;
  svg: string;
  /** A page is not cut through it. */
  whole?: boolean;
  /** It goes to the one page that holds its middle. */
  text?: boolean;
}

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface Context {
  alpha: number;
  layer: number;
  clip?: Box & { radius: number };
  underline?: string;
  strike?: string;
  link?: string | undefined;
}

const faces = {
  Carlito: ['Regular', 'Bold', 'Italic', 'BoldItalic'],
  Caladea: ['Regular', 'Bold', 'Italic', 'BoldItalic'],
  LiberationSans: ['Regular', 'Bold', 'Italic', 'BoldItalic'],
  LiberationSerif: ['Regular', 'Bold', 'Italic', 'BoldItalic'],
  LiberationMono: ['Regular', 'Bold', 'Italic', 'BoldItalic'],
  Selawik: ['Regular', 'Bold'],
  TeXGyreAdventor: ['Regular', 'Bold', 'Italic', 'BoldItalic'],
  NotoSansArabic: ['Regular'],
} as const;
type Face = keyof typeof faces;

const named: Readonly<Record<string, Face>> = {
  calibri: 'Carlito',
  carlito: 'Carlito',
  cambria: 'Caladea',
  caladea: 'Caladea',
  arial: 'LiberationSans',
  helvetica: 'LiberationSans',
  'liberation sans': 'LiberationSans',
  'sans-serif': 'LiberationSans',
  'system-ui': 'LiberationSans',
  '-apple-system': 'LiberationSans',
  'times new roman': 'LiberationSerif',
  times: 'LiberationSerif',
  georgia: 'LiberationSerif',
  'liberation serif': 'LiberationSerif',
  serif: 'LiberationSerif',
  'ui-serif': 'LiberationSerif',
  'courier new': 'LiberationMono',
  courier: 'LiberationMono',
  consolas: 'LiberationMono',
  menlo: 'LiberationMono',
  monaco: 'LiberationMono',
  'liberation mono': 'LiberationMono',
  'ui-monospace': 'LiberationMono',
  monospace: 'LiberationMono',
  'segoe ui': 'Selawik',
  selawik: 'Selawik',
  'century gothic': 'TeXGyreAdventor',
  'tex gyre adventor': 'TeXGyreAdventor',
};

const faceOf = (family: string): Face => {
  for (const name of family.split(',')) {
    const found = named[name.trim().replace(/["']/g, '').toLowerCase()];
    if (found) return found;
  }
  return 'LiberationSans';
};

const loading = new Map<Face, Promise<unknown>>();
/** The embedded fonts under names of their own, to know how wide the PDF will write. */
const alias = (face: Face) => `MaxellePdf-${face}`;
function loadFace(face: Face): Promise<unknown> {
  let found = loading.get(face);
  if (!found) {
    const has: readonly string[] = faces[face];
    found = Promise.all(
      has.map(async (variant) => {
        const font = new FontFace(
          alias(face),
          await (await fontFile(face, variant)).arrayBuffer(),
          {
            weight: variant.startsWith('Bold') ? 'bold' : 'normal',
            style: variant.endsWith('Italic') ? 'italic' : 'normal',
          },
        );
        document.fonts.add(await font.load());
      }),
    );
    loading.set(face, found);
    found.catch(() => loading.delete(face));
  }
  return found;
}
async function fontFile(face: Face, variant: string): Promise<Blob> {
  const ending = face === 'TeXGyreAdventor' ? 'otf' : 'ttf';
  const response = await fetch(new URL(`./assets/${face}-${variant}.${ending}`, document.baseURI));
  if (!response.ok) throw new Error('A font could not be read.');
  return response.blob();
}

/** Gives pdfmake these embedded faces. */
export async function embed(used: readonly Face[]): Promise<void> {
  const files: Record<string, string> = {};
  const families: Record<string, Record<string, string>> = {};
  for (const face of used) {
    const has: readonly string[] = faces[face];
    const names: Record<string, string> = {};
    for (const [slot, variant] of [
      ['normal', 'Regular'],
      ['bold', 'Bold'],
      ['italics', 'Italic'],
      ['bolditalics', 'BoldItalic'],
    ] as const) {
      const bold = variant.startsWith('Bold') && has.includes('Bold');
      const exact = has.includes(variant) ? variant : bold ? 'Bold' : 'Regular';
      const file = `${face}-${exact}`;
      files[file] ??= (await readUrl(await fontFile(face, exact))).split(',')[1]!;
      names[slot] = file;
    }
    families[face] = names;
  }
  pdfMake.addVirtualFileSystem(files);
  pdfMake.addFonts(families);
}

const n = (value: number) => String(Math.round(value * 100) / 100);
const xml = (text: string) =>
  text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`);

/** What the fonts that are embedded can write. The rest is drawn as a picture. */
const writable =
  /^[\t\n\r\u0020-\u024f\u0259\u02b0-\u052f\u0590-\u06ff\u1e00-\u1fff\u2000-\u206f\u20a0-\u20cf\u2100-\u21ff\u2200-\u22ff\u2500-\u25ff\ufb00-\ufb06]*$/;

let pen: CanvasRenderingContext2D | undefined;
const scratch = (): CanvasRenderingContext2D => {
  if (!pen) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    pen = canvas.getContext('2d', { willReadFrequently: true })!;
  }
  return pen;
};

export interface Colour {
  rgb: string;
  alpha: number;
}
const colours = new Map<string, Colour>();
export function colour(css: string): Colour {
  let found = colours.get(css);
  if (!found) {
    const parts = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(css);
    let values: number[];
    if (parts) values = [+parts[1]!, +parts[2]!, +parts[3]!, +(parts[4] ?? 1)];
    else {
      const context = scratch();
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = 'rgba(0,0,0,0)';
      context.fillStyle = css;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      values = [r!, g!, b!, a! / 255];
    }
    const [r, g, b, alpha] = values as [number, number, number, number];
    found = { rgb: `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`, alpha };
    colours.set(css, found);
  }
  return found;
}

const paint = (kind: 'fill' | 'stroke', css: string, alpha: number): string | undefined => {
  const { rgb, alpha: own } = colour(css);
  const total = own * alpha;
  if (total <= 0.004) return undefined;
  return `${kind}="${rgb}"${total < 1 ? ` ${kind}-opacity="${n(total)}"` : ''}`;
};

type Radii = [number, number, number, number];
function shape({ left: x, top: y, width: w, height: h }: Box, radii: Radii, attrs: string): string {
  if (!radii.some((r) => r > 0))
    return `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" ${attrs}/>`;
  const fit = Math.min(1, w / 2 / Math.max(...radii), h / 2 / Math.max(...radii));
  const [a, b, c, d] = radii.map((r) => r * fit) as Radii;
  const arc = (r: number, dx: number, dy: number) =>
    r ? `A${n(r)} ${n(r)} 0 0 1 ${n(dx)} ${n(dy)}` : '';
  return `<path d="M${n(x + a)} ${n(y)}H${n(x + w - b)}${arc(b, x + w, y + b)}V${n(y + h - c)}${arc(c, x + w - c, y + h)}H${n(x + d)}${arc(d, x, y + h - d)}V${n(y + a)}${arc(a, x + a, y)}Z" ${attrs}/>`;
}

/** Splits at the commas that are not inside brackets. */
function parts(list: string): string[] {
  const found = [''];
  let depth = 0;
  for (const sign of list) {
    depth += sign === '(' ? 1 : sign === ')' ? -1 : 0;
    if (sign === ',' && !depth) found.push('');
    else found[found.length - 1] += sign;
  }
  return found;
}

let ids = 0;

function gradient(value: string, box: Box, alpha: number, radii: Radii): string {
  const [, kind, inner] = /^(?:repeating-)?(linear|radial|conic)-gradient\((.*)\)$/s.exec(value)!;
  const list = parts(inner!).map((part) => part.trim());
  const isColour = (part: string) => /^(?:rgba?|hsla?|color|lab|lch|oklab|oklch)\(|^#/.test(part);
  const head = isColour(list[0]!) ? '' : list.shift()!;
  const { left, top, width, height } = box;
  let angle = 180;
  const degrees = /^(-?[\d.]+)deg/.exec(head);
  if (degrees) angle = +degrees[1]!;
  else if (head.startsWith('to ')) {
    const x = head.includes('left') ? -1 : head.includes('right') ? 1 : 0;
    const y = head.includes('top') ? -1 : head.includes('bottom') ? 1 : 0;
    angle = (Math.atan2(x * (y ? height : 1), -y * (x ? width : 1)) * 180) / Math.PI;
  }
  const radian = (angle * Math.PI) / 180;
  const [sin, cos] = [Math.sin(radian), Math.cos(radian)];
  const length = Math.abs(width * sin) + Math.abs(height * cos) || 1;
  const stops = list.flatMap((part) => {
    const at = /\)\s+(-?[\d.]+)(%|px)|#\w+\s+(-?[\d.]+)(%|px)/.exec(part);
    const css = /^(?:[a-z]+\([^()]*(?:\([^()]*\))?[^()]*\)|#\w+)/.exec(part)?.[0];
    if (!css) return [];
    const unit = at?.[2] ?? at?.[4];
    const place = at ? +(at[1] ?? at[3])! / (unit === '%' ? 100 : length) : undefined;
    return [{ css, place }];
  });
  if (!stops.length) return '';
  stops.forEach((stop, index) => {
    if (stop.place !== undefined) return;
    if (index === 0) stop.place = 0;
    else if (index === stops.length - 1) stop.place = 1;
    else {
      const next = stops.findIndex((other, at) => at > index && other.place !== undefined);
      const end = next < 0 ? 1 : stops[next]!.place!;
      const from = stops[index - 1]!.place!;
      stop.place = from + (end - from) / ((next < 0 ? stops.length - 1 : next) - index + 1);
    }
  });
  const inside = stops
    .map(({ css, place }) => {
      const { rgb, alpha: own } = colour(css);
      return `<stop offset="${n(Math.max(0, Math.min(1, place!)))}" stop-color="${rgb}" stop-opacity="${n(own * alpha)}"/>`;
    })
    .join('');
  const id = `g${++ids}`;
  const [x, y] = [left + width / 2, top + height / 2];
  if (kind === 'conic')
    return shape(box, radii, paint('fill', stops[0]!.css, alpha) ?? 'fill="none"');
  const def =
    kind === 'radial'
      ? `<radialGradient id="${id}" gradientUnits="userSpaceOnUse" cx="${n(x)}" cy="${n(y)}" r="${n(Math.hypot(width, height) / 2)}">${inside}</radialGradient>`
      : `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n(x - (sin * length) / 2)}" y1="${n(y + (cos * length) / 2)}" x2="${n(x + (sin * length) / 2)}" y2="${n(y - (cos * length) / 2)}">${inside}</linearGradient>`;
  return def + shape(box, radii, `fill="url(#${id})"`);
}

const sides = ['Top', 'Right', 'Bottom', 'Left'] as const;

function borders(style: CSSStyleDeclaration, box: Box, radii: Radii, alpha: number): string {
  const edges = sides.map((side) => {
    const width = parseFloat(style[`border${side}Width`]) || 0;
    const line = style[`border${side}Style`];
    const css = style[`border${side}Color`];
    return width && line !== 'none' && line !== 'hidden' ? { width, line, css } : undefined;
  });
  const [first] = edges;
  const dash = (line: string, width: number) =>
    line === 'dashed'
      ? ` stroke-dasharray="${n(width * 3)} ${n(width * 2)}"`
      : line === 'dotted'
        ? ` stroke-dasharray="${n(width)} ${n(width)}"`
        : '';
  if (
    first &&
    edges.every((e) => e?.width === first.width && e.css === first.css && e.line === first.line)
  ) {
    const stroke = paint('stroke', first.css, alpha);
    if (!stroke) return '';
    const half = first.width / 2;
    const inner = {
      left: box.left + half,
      top: box.top + half,
      width: Math.max(0, box.width - first.width),
      height: Math.max(0, box.height - first.width),
    };
    return shape(
      inner,
      radii.map((r) => Math.max(0, r - half)) as Radii,
      `fill="none" ${stroke} stroke-width="${n(first.width)}"${dash(first.line, first.width)}`,
    );
  }
  const { left: x, top: y, width: w, height: h } = box;
  return edges
    .map((edge, index) => {
      const stroke = edge && paint('stroke', edge.css, alpha);
      if (!edge || !stroke) return '';
      const half = edge.width / 2;
      const [x1, y1, x2, y2] = [
        [x, y + half, x + w, y + half],
        [x + w - half, y, x + w - half, y + h],
        [x, y + h - half, x + w, y + h - half],
        [x + half, y, x + half, y + h],
      ][index]!;
      return `<line x1="${n(x1!)}" y1="${n(y1!)}" x2="${n(x2!)}" y2="${n(y2!)}" ${stroke} stroke-width="${n(edge.width)}"${dash(edge.line, edge.width)}/>`;
    })
    .join('');
}

const readUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

const widest = 2400;
function redrawn(source: CanvasImageSource, width: number, height: number): string {
  const fit = Math.min(1, widest / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * fit));
  canvas.height = Math.max(1, Math.round(height * fit));
  canvas.getContext('2d')!.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}

const kept = /^data:image\/(?:png|jpeg);base64,/;

interface Sized {
  width: number;
  height: number;
}

/** Where a background picture goes, as often as it repeats. */
function tiles(style: CSSStyleDeclaration, layer: number, box: Box, natural: Sized): Box[] {
  const nth = (value: string) => parts(value)[layer % parts(value).length]!.trim();
  const size = nth(style.backgroundSize);
  let { width, height } = natural;
  if (size === 'contain' || size === 'cover') {
    const fit = (size === 'contain' ? Math.min : Math.max)(box.width / width, box.height / height);
    width *= fit;
    height *= fit;
  } else {
    const [x = 'auto', y = 'auto'] = size.split(' ');
    const length = (value: string, whole: number) =>
      value === 'auto'
        ? undefined
        : value.endsWith('%')
          ? (whole * parseFloat(value)) / 100
          : parseFloat(value);
    const [w, h] = [length(x, box.width), length(y, box.height)];
    [width, height] = [
      w ?? (h === undefined ? width : (width * h) / height),
      h ?? (w === undefined ? height : (height * w) / width),
    ];
  }
  if (!(width >= 1 && height >= 1)) return [];
  const [px = '0%', py = '0%'] = nth(style.backgroundPosition).split(' ');
  const offset = (value: string, free: number) =>
    value.endsWith('%') ? (free * parseFloat(value)) / 100 : parseFloat(value) || 0;
  const left = box.left + offset(px, box.width - width);
  const top = box.top + offset(py, box.height - height);
  const repeat = nth(style.backgroundRepeat);
  const along = (at: number, size: number, from: number, whole: number, repeats: boolean) => {
    if (!repeats) return [at];
    const places = [];
    for (let next = at - Math.ceil((at - from) / size) * size; next < from + whole; next += size)
      places.push(next);
    return places;
  };
  const across = repeat === 'repeat' || repeat === 'repeat-x';
  const down = repeat === 'repeat' || repeat === 'repeat-y';
  const xs = along(left, width, box.left, box.width, across);
  const ys = along(top, height, box.top, box.height, down);
  // A tiny pattern over a large area is left out rather than written thousands of times.
  if (xs.length * ys.length > 400) return [];
  return ys.flatMap((y) => xs.map((x) => ({ left: x, top: y, width, height })));
}

/**
 * Pictures as PNG or JPEG data. `blobs` holds what an address that the page may not load stands
 * for.
 */
async function pictures(
  elements: readonly Element[],
  blobs: ReadonlyMap<string, Blob>,
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const view = elements[0]?.ownerDocument.defaultView;
  const addresses = new Set<string>();
  for (const element of elements) {
    if (element.localName === 'img') {
      const image = element as HTMLImageElement;
      addresses.add(image.currentSrc || image.src);
    }
    const background = view!.getComputedStyle(element).backgroundImage;
    for (const [, url] of background.matchAll(/url\("(data:[^"]+|blob:[^"]+)"\)/g))
      addresses.add(url!);
  }
  for (const address of addresses) {
    try {
      const blob = blobs.get(address);
      if (kept.test(address)) found.set(address, address);
      else if (blob) {
        const url = await readUrl(blob);
        if (kept.test(url)) found.set(address, url);
        else {
          const bitmap = await createImageBitmap(blob);
          found.set(address, redrawn(bitmap, bitmap.width, bitmap.height));
        }
      } else if (address.startsWith('data:image/')) {
        const image = new Image();
        image.src = address;
        await image.decode();
        found.set(address, redrawn(image, image.naturalWidth || 300, image.naturalHeight || 150));
      }
    } catch {
      // A picture that cannot be read leaves its place empty.
    }
  }
  return found;
}

const ordinal = (type: string, value: number): string => {
  if (type === 'disc') return '•';
  if (type === 'circle') return '◦';
  if (type === 'square') return '▪';
  if (type.includes('alpha') || type.includes('latin')) {
    const letter = String.fromCharCode(97 + ((value - 1) % 26));
    return (type.startsWith('upper') ? letter.toUpperCase() : letter) + '.';
  }
  if (type.includes('roman')) {
    let rest = value;
    let out = '';
    for (const [size, sign] of [
      [1000, 'm'],
      [900, 'cm'],
      [500, 'd'],
      [400, 'cd'],
      [100, 'c'],
      [90, 'xc'],
      [50, 'l'],
      [40, 'xl'],
      [10, 'x'],
      [9, 'ix'],
      [5, 'v'],
      [4, 'iv'],
      [1, 'i'],
    ] as const)
      while (rest >= size) {
        out += sign;
        rest -= size;
      }
    return (type.startsWith('upper') ? out.toUpperCase() : out) + '.';
  }
  return `${value}.`;
};

const picture = ({ left, top, width, height }: Box, data: string, extra = '') =>
  `<image x="${n(left)}" y="${n(top)}" width="${n(width)}" height="${n(height)}" preserveAspectRatio="none" href="${data}"${extra}/>`;

/** Everything an element and those inside it show, in the pixels of its own document. */
export async function draw(
  root: Element,
  blobs: ReadonlyMap<string, Blob> = new Map(),
): Promise<Drawn[]> {
  const doc = root.ownerDocument;
  const view = doc.defaultView!;
  const elements = [root, ...root.querySelectorAll('*')];
  const images = await pictures(elements, blobs);
  const sizes = new Map<string, Sized>();
  for (const [address, data] of images) {
    const image = new Image();
    image.src = data;
    await image.decode().catch(() => {});
    sizes.set(address, { width: image.naturalWidth, height: image.naturalHeight });
  }
  const wanted = new Set<Face>(elements.map((e) => faceOf(view.getComputedStyle(e).fontFamily)));
  if (/[\u0600-\u06ff]/.test(root.textContent ?? '')) wanted.add('NotoSansArabic');
  await Promise.all([...wanted].map(loadFace));
  const meter = doc.createElement('canvas').getContext('2d')!;
  const range = doc.createRange();
  const items: Drawn[] = [];

  const clipped = (svg: string, box: Box, context: Context): string | undefined => {
    const clip = context.clip;
    if (!clip) return svg;
    const right = clip.left + clip.width;
    const bottom = clip.top + clip.height;
    if (
      box.left >= right ||
      box.top >= bottom ||
      box.left + box.width <= clip.left ||
      box.top + box.height <= clip.top
    )
      return undefined;
    if (
      !clip.radius &&
      box.left >= clip.left - 1 &&
      box.top >= clip.top - 1 &&
      box.left + box.width <= right + 1 &&
      box.top + box.height <= bottom + 1
    )
      return svg;
    const id = `c${++ids}`;
    const r = clip.radius;
    return `<clipPath id="${id}">${shape(clip, [r, r, r, r], '')}</clipPath><g clip-path="url(#${id})">${svg}</g>`;
  };
  const add = (
    svg: string,
    box: Box,
    context: Context,
    extra: Pick<Drawn, 'whole' | 'text'> = {},
  ) => {
    if (!svg) return;
    let drawn = clipped(svg, box, context);
    if (!drawn) return;
    if (context.link) drawn = `<a href="${xml(context.link)}">${drawn}</a>`;
    const { clip } = context;
    items.push({
      layer: context.layer,
      top: Math.max(box.top, clip?.top ?? -Infinity),
      bottom: Math.min(box.top + box.height, clip ? clip.top + clip.height : Infinity),
      svg: drawn,
      ...extra,
    });
  };

  /** A run of words on one line. */
  const words = (
    text: string,
    box: Box,
    style: CSSStyleDeclaration,
    context: Context,
    own?: string,
    /** Its box ends before the space after the word, which a justified line stretches. */
    justified = false,
  ) => {
    if (box.width <= 0 || box.height <= 0) return;
    const size = parseFloat(style.fontSize) || 0;
    if (size < 1) return;
    meter.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const metrics = meter.measureText('Hg');
    const ascent = metrics.fontBoundingBoxAscent || size * 0.8;
    const descent = metrics.fontBoundingBoxDescent || size * 0.2;
    const baseline = box.top + (box.height - ascent - descent) / 2 + ascent;
    const fillColour = own || style.getPropertyValue('-webkit-text-fill-color') || style.color;
    let css = colour(fillColour).alpha ? fillColour : style.color;
    // Words filled with a gradient take its first colour.
    if (!colour(css).alpha) css = /rgba?\([^)]*\)/.exec(style.backgroundImage)?.[0] ?? 'rgb(0,0,0)';
    const fill = paint('fill', css, context.alpha);
    if (fill && text.trim()) {
      if (writable.test(text)) {
        const face = /[\u0600-\u06ff]/.test(text) ? 'NotoSansArabic' : faceOf(style.fontFamily);
        const bold = (parseInt(style.fontWeight, 10) || 400) >= 600;
        const italic = style.fontStyle !== 'normal';
        const measure = scratch();
        measure.font = `${italic ? 'italic ' : ''}${bold ? 'bold ' : ''}100px "${alias(face)}"`;
        const wide = (part: string) => (measure.measureText(part).width / 100) * size;
        // The drawing is read without the spaces at its ends, so they only move the start.
        const lead = /^\s*/.exec(text)![0];
        const natural = wide(justified ? text.trimEnd() : text);
        // Squeezed or stretched as a whole, so words end where they did on the screen.
        const squeeze = natural ? box.width / natural : 1;
        add(
          `<text transform="matrix(${squeeze.toFixed(4)} 0 0 1 ${n(box.left + wide(lead) * squeeze)} ${n(baseline)})" font-family="${face}" font-size="${n(size)}"${bold ? ' font-weight="bold"' : ''}${italic ? ' font-style="italic"' : ''} ${fill}>${xml(text.trim())}</text>`,
          box,
          context,
          { whole: true, text: true },
        );
      } else {
        const scale = 3;
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(box.width * scale);
        canvas.height = Math.ceil(box.height * scale);
        const context2d = canvas.getContext('2d')!;
        context2d.scale(scale, scale);
        context2d.font = meter.font;
        context2d.fillStyle = css;
        context2d.fillText(text, 0, baseline - box.top, box.width);
        add(
          `<image x="${n(box.left)}" y="${n(box.top)}" width="${n(box.width)}" height="${n(box.height)}" preserveAspectRatio="none" href="${canvas.toDataURL('image/png')}"/>`,
          box,
          context,
          { whole: true, text: true },
        );
      }
    }
    const thick = Math.max(0.75, size / 16);
    for (const [css, y] of [
      [context.underline, baseline + size * 0.12],
      [context.strike, baseline - size * 0.28],
    ] as const) {
      const stroke = css && paint('stroke', css, context.alpha);
      if (stroke)
        add(
          `<line x1="${n(box.left)}" y1="${n(y)}" x2="${n(box.left + box.width)}" y2="${n(y)}" ${stroke} stroke-width="${n(thick)}"/>`,
          box,
          { ...context, link: undefined },
          { text: true },
        );
    }
  };

  const transform = (text: string, style: CSSStyleDeclaration) =>
    style.textTransform === 'uppercase'
      ? text.toUpperCase()
      : style.textTransform === 'lowercase'
        ? text.toLowerCase()
        : style.textTransform === 'capitalize'
          ? text.replace(/(^|\s)(\p{L})/gu, (_, gap: string, letter: string) =>
              gap.concat(letter.toUpperCase()),
            )
          : text;

  const textNode = (node: Text, style: CSSStyleDeclaration, context: Context) => {
    const data = node.data;
    if (!data) return;
    const preserved = style.whiteSpace.startsWith('pre') || style.whiteSpace === 'break-spaces';
    const clean = (text: string) =>
      transform(
        preserved ? text.replace(/[\r\n]/g, '').replace(/\t/g, '    ') : text.replace(/\s+/g, ' '),
        style,
      );
    range.selectNodeContents(node);
    const whole = [...range.getClientRects()].filter((rect) => rect.width > 0);
    const spread = style.textAlign === 'justify' || parseFloat(style.wordSpacing) > 0;
    const gaps = preserved && /^\s|\t/.test(data);
    if (whole.length === 1 && !spread && !gaps)
      return words(clean(data), whole[0]!, style, context);
    if (!whole.length) return;
    let run = '';
    let box: { left: number; top: number; right: number; height: number } | undefined;
    const flush = (justified = false) => {
      if (box)
        words(
          clean(run),
          { left: box.left, top: box.top, width: box.right - box.left, height: box.height },
          style,
          context,
          undefined,
          justified,
        );
      run = '';
      box = undefined;
    };
    let offset = 0;
    for (const sign of data) {
      range.setStart(node, offset);
      range.setEnd(node, (offset += sign.length));
      const rect = [...range.getClientRects()].find((found) => found.width > 0);
      if (!rect) continue;
      if (box && Math.abs(rect.top - box.top) > rect.height / 2) flush();
      // Their width is kept by starting the next run where it was.
      if (sign === '\t' || (!box && /\s/.test(sign))) {
        flush();
        continue;
      }
      run += sign;
      if (spread && box && /\s/.test(sign)) {
        flush(true);
        continue;
      }
      box = box
        ? {
            left: Math.min(box.left, rect.left),
            top: box.top,
            right: Math.max(box.right, rect.right),
            height: Math.max(box.height, rect.height),
          }
        : { left: rect.left, top: rect.top, right: rect.right, height: rect.height };
    }
    flush();
  };

  const vector = (element: SVGSVGElement, box: Box, context: Context) => {
    const copy = element.cloneNode(true) as SVGSVGElement;
    const from = [element, ...element.querySelectorAll('*')];
    const to = [copy, ...copy.querySelectorAll('*')];
    from.forEach((source, index) => {
      const style = view.getComputedStyle(source);
      const target = to[index]!;
      if (style.display === 'none' || style.visibility === 'hidden')
        return target.setAttribute('display', 'none');
      for (const name of [
        'fill',
        'fill-opacity',
        'stroke',
        'stroke-width',
        'stroke-opacity',
        'stroke-dasharray',
        'stroke-linecap',
        'stroke-linejoin',
        'opacity',
        'stop-color',
        'stop-opacity',
        'font-size',
        'font-weight',
        'font-style',
        'text-anchor',
      ]) {
        const value = style.getPropertyValue(name);
        if (value)
          target.setAttribute(name, value.replace(/url\("?[^#)]*(#[^")]+)"?\)/, 'url($1)'));
      }
      if (/^(?:text|tspan)$/.test(source.localName))
        target.setAttribute('font-family', faceOf(style.fontFamily));
      target.removeAttribute('style');
      target.removeAttribute('class');
    });
    copy.setAttribute('x', n(box.left));
    copy.setAttribute('y', n(box.top));
    copy.setAttribute('width', n(box.width));
    copy.setAttribute('height', n(box.height));
    add(new XMLSerializer().serializeToString(copy), box, context, { whole: true });
  };

  const element = (node: Element, outer: Context, counted: number) => {
    const style = view.getComputedStyle(node);
    if (style.display === 'none' || style.opacity === '0') return;
    const shown = style.visibility === 'visible';
    const box = node.getBoundingClientRect();
    const context: Context = { ...outer, alpha: outer.alpha * (parseFloat(style.opacity) || 1) };
    if (style.position !== 'static') {
      const z = parseInt(style.zIndex, 10);
      context.layer = Number.isNaN(z) ? Math.max(outer.layer, 0.5) : z || 0.5;
    }
    const line = style.textDecorationLine;
    if (line.includes('underline')) context.underline = style.textDecorationColor;
    if (line.includes('line-through')) context.strike = style.textDecorationColor;
    const href = node.localName === 'a' ? (node as HTMLAnchorElement).getAttribute('href') : null;
    if (href && /^(?:https?|mailto):/i.test(href)) context.link = href;

    const radii = (['TopLeft', 'TopRight', 'BottomRight', 'BottomLeft'] as const).map((corner) => {
      const value = style[`border${corner}Radius`];
      return value.endsWith('%')
        ? (parseFloat(value) / 100) * Math.min(box.width, box.height)
        : parseFloat(value) || 0;
    }) as Radii;

    if (shown && box.width > 0 && box.height > 0) {
      // An inline box that wraps has one rectangle for every line.
      const boxes = style.display === 'inline' ? [...node.getClientRects()] : [box];
      const small = box.height < 260;
      for (const own of boxes) {
        const fill = paint('fill', style.backgroundColor, context.alpha);
        const clipsToText = style.getPropertyValue('-webkit-background-clip') === 'text';
        if (fill && !clipsToText)
          add(shape(own, radii, fill), own, context, {
            whole: small && node.localName !== 'body',
          });
        if (style.backgroundImage !== 'none' && !clipsToText)
          for (const [index, layer] of [...parts(style.backgroundImage).entries()].reverse()) {
            const value = layer.trim();
            const url = /^url\("(.*)"\)$/.exec(value)?.[1];
            const data = url && images.get(url);
            if (data) {
              const { left, top, width, height } = own;
              const clip = { left, top, width, height, radius: radii[0] };
              const size = sizes.get(url!)!;
              for (const tile of tiles(style, index, own, size))
                add(picture(tile, data), tile, { ...context, clip });
            } else if (value.includes('-gradient('))
              add(gradient(value, own, context.alpha, radii), own, context);
          }
        add(borders(style, own, radii, context.alpha), own, context, {
          whole: small,
        });
      }
    }
    if (node.localName === 'tr') add('<g/>', box, context, { whole: true });

    if (shown && node.localName === 'svg') return vector(node as SVGSVGElement, box, context);
    if (shown && (node.localName === 'img' || node.localName === 'canvas')) {
      const image = node as HTMLImageElement;
      let data: string | undefined;
      let natural = { width: image.naturalWidth, height: image.naturalHeight };
      if (node.localName === 'canvas') {
        const canvas = node as HTMLCanvasElement;
        natural = canvas;
        data = canvas.width && canvas.height ? canvas.toDataURL('image/png') : undefined;
      } else data = images.get(image.currentSrc || image.src);
      const edge = (name: string) =>
        (parseFloat(style.getPropertyValue(`padding-${name}`)) || 0) +
        (parseFloat(style.getPropertyValue(`border-${name}-width`)) || 0);
      const inner = {
        left: box.left + edge('left'),
        top: box.top + edge('top'),
        width: box.width - edge('left') - edge('right'),
        height: box.height - edge('top') - edge('bottom'),
      };
      let place = inner;
      const fit = style.objectFit;
      if (natural.width && natural.height && fit !== 'fill') {
        const least = Math.min(inner.width / natural.width, inner.height / natural.height);
        const scale =
          fit === 'cover'
            ? Math.max(inner.width / natural.width, inner.height / natural.height)
            : fit === 'none'
              ? 1
              : fit === 'scale-down'
                ? Math.min(1, least)
                : least;
        const width = natural.width * scale;
        const height = natural.height * scale;
        place = {
          left: inner.left + (inner.width - width) / 2,
          top: inner.top + (inner.height - height) / 2,
          width,
          height,
        };
      }
      if (data && inner.width > 0 && inner.height > 0) {
        const r = radii[0];
        const opacity = context.alpha < 1 ? ` opacity="${n(context.alpha)}"` : '';
        const spills = place.width > inner.width + 1 || place.height > inner.height + 1;
        add(
          picture(place, data, opacity),
          place,
          r || spills ? { ...context, clip: { ...inner, radius: r } } : context,
          { whole: true },
        );
      }
      return;
    }
    if (shown && (node.localName === 'input' || node.localName === 'textarea')) {
      const field = node as HTMLInputElement;
      if (field.type === 'checkbox' || field.type === 'radio') {
        const round = field.type === 'radio' ? box.width / 2 : 2;
        add(
          shape(
            box,
            [round, round, round, round],
            `fill="${field.checked ? 'rgb(30,110,230)' : 'rgb(255,255,255)'}" stroke="rgb(120,120,120)"`,
          ),
          box,
          context,
          { whole: true },
        );
        return;
      }
      if (field.type === 'hidden') return;
      const value =
        field.type === 'password'
          ? '•'.repeat(field.value.length)
          : field.value || field.placeholder;
      meter.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const left = box.left + (parseFloat(style.paddingLeft) || 0) + 1;
      const size = parseFloat(style.fontSize) || 12;
      const top =
        field.localName === 'textarea'
          ? box.top + (parseFloat(style.paddingTop) || 0)
          : box.top + (box.height - size * 1.2) / 2;
      value.split('\n').forEach((text, index) =>
        words(
          text,
          {
            left,
            top: top + index * size * 1.2,
            width: Math.min(meter.measureText(text).width, box.right - left),
            height: size * 1.2,
          },
          style,
          context,
        ),
      );
      return;
    }
    if (node.localName === 'select') {
      const chosen = (node as HTMLSelectElement).selectedOptions[0]?.text ?? '';
      meter.font = `${style.fontSize} ${style.fontFamily}`;
      const size = parseFloat(style.fontSize) || 12;
      words(
        chosen,
        {
          left: box.left + 6,
          top: box.top + (box.height - size * 1.2) / 2,
          width: Math.min(meter.measureText(chosen).width, box.width - 8),
          height: size * 1.2,
        },
        style,
        context,
      );
      return;
    }
    if (/^(?:iframe|video|object|embed|audio|script|style|noscript|template)$/.test(node.localName))
      return;

    // The editor writes list numbers with a pseudo element, which has no text to measure.
    const marker = node.getAttribute('data-docx-marker-text');
    if (shown && marker) words(marker, box, style, context);

    if (shown && style.display === 'list-item' && style.listStyleType !== 'none') {
      const size = parseFloat(style.fontSize) || 16;
      const text = /^["']/.test(style.listStyleType)
        ? style.listStyleType.slice(1, -1)
        : ordinal(style.listStyleType, counted);
      meter.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const width = meter.measureText(text).width;
      const height = parseFloat(style.lineHeight) || size * 1.25;
      const gap = /^[•◦▪]$/.test(text) ? 0.55 : 0.35;
      words(
        text,
        {
          left: style.listStylePosition === 'inside' ? box.left : box.left - width - size * gap,
          top: box.top + (parseFloat(style.paddingTop) || 0),
          width,
          height,
        },
        style,
        context,
        view.getComputedStyle(node, '::marker').color,
      );
    }

    if (
      style.overflowX !== 'visible' &&
      node !== root &&
      node.localName !== 'html' &&
      node.localName !== 'body'
    ) {
      const outside = context.clip;
      const left = Math.max(box.left, outside?.left ?? -Infinity);
      const top = Math.max(box.top, outside?.top ?? -Infinity);
      context.clip = {
        left,
        top,
        width: Math.max(
          0,
          Math.min(box.right, outside ? outside.left + outside.width : Infinity) - left,
        ),
        height: Math.max(
          0,
          Math.min(box.bottom, outside ? outside.top + outside.height : Infinity) - top,
        ),
        radius: radii[0] || outside?.radius || 0,
      };
    }
    // A heading stays with the first line after it.
    if (/^h[1-6]$/.test(node.localName))
      add(
        '<g/>',
        { left: box.left, top: box.top, width: box.width, height: box.height + 48 },
        context,
        { whole: true },
      );
    let count = node.localName === 'ol' ? (node as HTMLOListElement).start : 1;
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        if (shown) textNode(child as Text, style, context);
      } else if (child.nodeType === 1) {
        const inner = child as Element;
        const item = inner.localName === 'li' ? (inner as HTMLLIElement) : undefined;
        if (item?.value) count = item.value;
        element(inner, context, count);
        if (item) count++;
      }
    }
  };
  element(root, { alpha: 1, layer: 0 }, 1);
  return items.sort((a, b) => a.layer - b.layer);
}

/** One page from the part of the drawing between two heights. */
export function sheetOf(
  items: readonly Drawn[],
  { left, top, width, height }: Box,
  { margin = 0, until = top + height, background = 'white' } = {},
): PdfPage {
  const inside = items.filter((item) =>
    item.text
      ? (item.top + item.bottom) / 2 >= top && (item.top + item.bottom) / 2 < until
      : item.bottom > top && item.top < until,
  );
  // A nested drawing is cut by a path. A clipPath becomes a soft mask, which Apple's viewers cut short.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${n(width)}" height="${n(height)}" viewBox="0 0 ${n(width)} ${n(height)}"><rect width="${n(width)}" height="${n(height)}" fill="${colour(background).rgb}"/><svg x="0" y="${n(margin)}" width="${n(width)}" height="${n(until - top)}" viewBox="${n(left)} ${n(top)} ${n(width)} ${n(until - top)}">${inside.map((item) => item.svg).join('')}</svg></svg>`;
  return { width, height, svg };
}

/** `scale` is how many points a pixel of a page is. */
export async function pagesPdf(
  pages: readonly PdfPage[],
  title: string,
  scale = 0.75,
): Promise<Uint8Array> {
  const used = (Object.keys(faces) as Face[]).filter((face) =>
    pages.some(({ svg }) => svg.includes(`font-family="${face}"`)),
  );
  await embed(used);
  const content = pages.map((page) => ({
    pageSize: { width: page.width * scale, height: page.height * scale },
    pageMargins: [0, 0, 0, 0],
    section: [{ svg: page.svg, width: page.width * scale }],
  }));
  return new Uint8Array(
    await pdfMake
      .createPdf({
        content,
        info: { title, creator: 'Maxelle' },
        ...(used[0] ? { defaultStyle: { font: used[0] } } : {}),
      })
      .getBuffer(),
  );
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

/** Lays the file out once more, off the screen, so the editor the person sees is not touched. */
export async function wordPdf(
  data: Uint8Array,
  title: string,
  language: string,
): Promise<Uint8Array> {
  const { Writer } = await import('./writer.js');
  // The app's policy fetches no blob address, so the picture behind one is kept when it is made.
  const blobs = new Map<string, Blob>();
  const address = URL.createObjectURL;
  URL.createObjectURL = (object) => {
    const url = address.call(URL, object);
    if (object instanceof Blob) blobs.set(url, object);
    return url;
  };
  const host = document.createElement('div');
  host.setAttribute('aria-hidden', 'true');
  host.inert = true;
  Object.assign(host.style, { position: 'fixed', left: '-30000px', top: '0' });
  let writer: InstanceType<typeof Writer> | undefined;
  try {
    writer = new Writer(data, { author: '', language }, { changed() {}, moved() {} });
    host.style.width = '2000px';
    host.append(writer.place);
    document.body.append(host);
    await writer.ready();
    const place = writer.place;
    let pages: HTMLElement[] = [];
    let before = '';
    for (let still = 0, turn = 0; still < 4 && turn < 300; turn++) {
      await settle();
      pages = [...place.querySelectorAll<HTMLElement>('.docx-page')];
      const now = `${pages.length} ${place.textContent?.length} ${place.querySelectorAll('img').length}`;
      still = now === before && document.fonts.status === 'loaded' ? still + 1 : 0;
      before = now;
    }
    if (!pages.length || pages.some((page) => page.dataset.materialized === 'false'))
      throw new Error('The pages of this document could not be laid out.');
    if (pages.length > mostPages) throw new Error(tooLong);
    const drawn: PdfPage[] = [];
    for (const page of pages) {
      // The app around it is dark, and a page inherits from it.
      page.style.setProperty('color', 'rgb(0, 0, 0)', 'important');
      const items = await draw(page, blobs);
      drawn.push(sheetOf(items, page.getBoundingClientRect()));
    }
    return await pagesPdf(drawn, title);
  } finally {
    URL.createObjectURL = address;
    writer?.close();
    host.remove();
  }
}

const mostPages = 300;
const mostElements = 30_000;
const tooLong = 'This is too long for a PDF.';
const desktop = 960;
const paper = { width: 595.28, height: 841.89 };
const edge = 32;

/** Pseudo elements have no place that can be asked for, so real ones take theirs. */
function realise(doc: Document): void {
  const view = doc.defaultView!;
  const made = [...doc.body.querySelectorAll<HTMLElement>('*'), doc.body].flatMap((host) =>
    host.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
    /^(?:img|input|br|hr|iframe|video|canvas|select|textarea)$/.test(host.localName)
      ? []
      : (['::before', '::after'] as const).flatMap((pseudo) => {
          const style = view.getComputedStyle(host, pseudo);
          const content = style.content;
          const attribute = /^attr\(([\w-]+)\)$/.exec(content)?.[1];
          const text = attribute
            ? (host.getAttribute(attribute) ?? '')
            : /^"(.*)"$/s.exec(content)?.[1]?.replace(/\\(["\\])/g, '$1');
          if (text === undefined) return [];
          const span = doc.createElement('span');
          span.textContent = text;
          for (const name of style)
            if (name !== 'content') span.style.setProperty(name, style.getPropertyValue(name));
          return [{ host, pseudo, span }];
        }),
  );
  for (const { host, pseudo, span } of made) {
    host.dataset.maxellePdf = '';
    host[pseudo === '::before' ? 'prepend' : 'append'](span);
  }
}

/** Where the next page begins, so that no line or picture is cut. */
function cut(items: readonly Drawn[], top: number, room: number): number {
  const find = (blocks: readonly Drawn[]) => {
    let at = top + room;
    for (let moved = true; moved; ) {
      moved = false;
      for (const item of blocks)
        if (item.top < at && item.bottom > at && item.top > top + 1) {
          at = item.top;
          moved = true;
        }
    }
    return at;
  };
  const whole = find(items.filter((item) => item.whole));
  return whole > top + room / 2 ? whole : find(items.filter((item) => item.text));
}

/**
 * The page is drawn by the same static markup and policy as the preview, and no script of it runs.
 * The frame shares the app's origin so that its layout can be read, which is safe only while its
 * sandbox never allows scripts.
 */
export async function webPdf(html: string, title: string): Promise<Uint8Array> {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-same-origin');
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.referrerPolicy = 'no-referrer';
  Object.assign(frame.style, {
    position: 'fixed',
    left: '-30000px',
    top: '0',
    border: '0',
    width: `${desktop}px`,
    height: `${Math.round((desktop * paper.height) / paper.width)}px`,
  });
  const loaded = new Promise((resolve) => frame.addEventListener('load', resolve, { once: true }));
  frame.srcdoc = staticPage(html);
  document.body.append(frame);
  try {
    await loaded;
    const doc = frame.contentDocument;
    if (!doc?.body) throw new Error('This page could not be drawn.');
    if (doc.getElementsByTagName('*').length > mostElements) throw new Error(tooLong);
    // What moves is shown as it ends.
    const still = doc.createElement('style');
    still.textContent =
      '*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;animation-iteration-count:1!important;transition:none!important}';
    doc.head.append(still);
    realise(doc);
    const done = doc.createElement('style');
    done.textContent =
      '[data-maxelle-pdf]::before,[data-maxelle-pdf]::after{content:none!important}';
    doc.head.append(done);
    const late = new Promise((resolve) => setTimeout(resolve, 5000));
    await Promise.race([
      Promise.allSettled(
        [...doc.images].map((image) => {
          image.loading = 'eager';
          return image.decode();
        }),
      ),
      late,
    ]);
    await Promise.race([doc.fonts.ready, late]);
    await settle();
    const view = doc.defaultView!;
    const root = doc.documentElement;
    // The background of the body covers the whole canvas when the root has none.
    const bare = view.getComputedStyle(root);
    const body = view.getComputedStyle(doc.body);
    if (bare.backgroundImage === 'none' && !colour(bare.backgroundColor).alpha) {
      root.style.minHeight = `${root.scrollHeight}px`;
      root.style.background = body.background;
      doc.body.style.background = 'none';
    }
    const items = await draw(root);
    const background = view.getComputedStyle(root).backgroundColor;
    const width = Math.min(desktop * 2, Math.max(desktop, root.scrollWidth));
    const height = (width * paper.height) / paper.width;
    const end = Math.max(
      doc.body.getBoundingClientRect().bottom,
      ...items.filter((item) => item.whole || item.text).map((item) => item.bottom),
    );
    const pages: PdfPage[] = [];
    for (let top = 0; top < end - 1; ) {
      const margin = top ? edge : 0;
      const until = end - top <= height - margin ? end : cut(items, top, height - margin - edge);
      pages.push(
        sheetOf(
          items,
          { left: 0, top, width, height },
          {
            margin,
            until: end - top <= height - margin ? top + height - margin : until,
            background: colour(background).alpha ? background : 'white',
          },
        ),
      );
      if (pages.length > mostPages) throw new Error(tooLong);
      top = until;
    }
    if (!pages.length)
      pages.push(sheetOf(items, { left: 0, top: 0, width, height }, { background: 'white' }));
    return await pagesPdf(pages, title, paper.width / width);
  } finally {
    frame.remove();
  }
}

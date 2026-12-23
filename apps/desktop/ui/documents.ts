// Loaded only when a document is read, shown or made. See files.ts.
import { strFromU8, unzipSync } from 'fflate';
import { marked, type Token, type Tokens } from 'marked';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfMake from 'pdfmake/build/pdfmake.js';
import fonts from 'pdfmake/build/vfs_fonts.js';
import type { Content, DocumentDefinition } from 'pdfmake/build/pdfmake.js';

GlobalWorkerOptions.workerSrc = new URL('./pdf/worker.js', document.baseURI).href;
pdfMake.addVirtualFileSystem(fonts);

const maxText = 400_000;
/** Below this a page is a scan, so the model gets it as a picture. */
const wordsOfPage = 40;
const scannedPages = 6;

const open = (data: Uint8Array) =>
  // The worker takes the memory over, so it gets its own copy.
  getDocument({
    data: data.slice(),
    wasmUrl: new URL('./pdf/', document.baseURI).href,
    enableXfa: false,
  });

type Pdf = Awaited<ReturnType<typeof open>['promise']>;

async function draw(pdf: Pdf, number: number, width: number, canvas: HTMLCanvasElement) {
  const page = await pdf.getPage(number);
  const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  await page.render({ canvas, viewport }).promise;
}

export const jpeg = (canvas: HTMLCanvasElement, quality = 0.85): string =>
  canvas.toDataURL('image/jpeg', quality).replace(/^[^,]*,/, '');

const locked = (error: unknown): never => {
  throw error instanceof Error && error.name === 'PasswordException'
    ? new Error('This PDF is protected with a password.')
    : new Error('This PDF could not be read.');
};

export interface Reading {
  text: string;
  thumb: string;
  pictures: string[];
}
export async function readPdf(data: Uint8Array): Promise<Reading> {
  const task = open(data);
  try {
    const pdf = await task.promise.catch(locked);
    const pages: string[] = [];
    let size = 0;
    for (let number = 1; number <= pdf.numPages && size < maxText; number++) {
      const { items } = await (await pdf.getPage(number)).getTextContent();
      const text = items
        .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
        .join('')
        .trim();
      pages.push(text);
      size += text.length;
    }
    const canvas = document.createElement('canvas');
    await draw(pdf, 1, 360, canvas);
    const thumb = jpeg(canvas);
    const pictures: string[] = [];
    if (size < wordsOfPage * pages.length)
      for (let number = 1; number <= Math.min(pdf.numPages, scannedPages); number++) {
        await draw(pdf, number, 1240, canvas);
        pictures.push(jpeg(canvas, 0.8));
      }
    const text = pages
      .map((page, index) => (pages.length > 1 && page ? `[Page ${index + 1}]\n${page}` : page))
      .filter(Boolean)
      .join('\n\n');
    return { text, thumb, pictures };
  } finally {
    await task.destroy();
  }
}

/** Draws every page into the host, each when it comes near. Returns what frees the document. */
export async function showPdf(data: Uint8Array, host: HTMLElement): Promise<() => void> {
  const task = open(data);
  const pdf = await task.promise.catch(locked);
  const width = Math.min(1600, host.clientWidth * Math.min(window.devicePixelRatio, 2));
  const near = new IntersectionObserver(
    (entries) => {
      for (const { isIntersecting, target } of entries)
        if (isIntersecting && target instanceof HTMLCanvasElement) {
          near.unobserve(target);
          void draw(pdf, Number(target.dataset.page), width, target).catch(() => {});
        }
    },
    { root: host.closest('.file-pages'), rootMargin: '600px' },
  );
  const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
  for (let number = 1; number <= pdf.numPages; number++) {
    const canvas = document.createElement('canvas');
    canvas.dataset.page = String(number);
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `Page ${number} of ${pdf.numPages}`);
    canvas.style.aspectRatio = `${first.width} / ${first.height}`;
    host.append(canvas);
    near.observe(canvas);
  }
  return () => {
    near.disconnect();
    void task.destroy();
  };
}

const entity: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
};
const plain = (value: string) =>
  value
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) =>
      name
        ? (entity[name] ?? all)
        : String.fromCodePoint(Math.min(0x10ffff, dec ? Number(dec) : parseInt(hex, 16))),
    );
const numbered = (names: string[]) =>
  names.sort((a, b) => Number(/\d+/.exec(a)?.[0] ?? 0) - Number(/\d+/.exec(b)?.[0] ?? 0));

/** The words of a Word, Excel or PowerPoint file. */
export function readOffice(data: Uint8Array, kind: 'docx' | 'xlsx' | 'pptx'): string {
  const wanted = {
    docx: /^word\/document\.xml$/,
    xlsx: /^xl\/(?:sharedStrings|workbook|worksheets\/sheet\d+)\.xml$/,
    pptx: /^ppt\/slides\/slide\d+\.xml$/,
  }[kind];
  let budget = 60_000_000;
  const parts = unzipSync(data, {
    // The size is checked before unpacking, so a small file cannot fill the memory.
    filter: ({ name, originalSize }) => wanted.test(name) && (budget -= originalSize) > 0,
  });
  const xml = (name: string) => (parts[name] ? strFromU8(parts[name]) : '');
  if (kind === 'docx')
    return plain(
      xml('word/document.xml')
        .replace(/<w:tab\/>|<\/w:tc>/g, '\t')
        .replace(/<\/w:p>|<w:br\/>/g, '\n'),
    )
      .trim()
      .slice(0, maxText);
  if (kind === 'pptx')
    return numbered(Object.keys(parts))
      .map((name, index) => `[Slide ${index + 1}]\n${plain(xml(name).replace(/<\/a:p>/g, '\n'))}`)
      .join('\n')
      .trim()
      .slice(0, maxText);
  const shared = [...xml('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(([, si]) =>
    plain(si.replace(/<rPh[\s\S]*?<\/rPh>/g, '')),
  );
  const titles = [...xml('xl/workbook.xml').matchAll(/<sheet [^>]*?name="([^"]*)"/g)].map(
    ([, name]) => plain(name),
  );
  const letters = (reference: string) =>
    [...reference.replace(/\d+/g, '')].reduce(
      (sum, letter) => sum * 26 + letter.charCodeAt(0) - 64,
      0,
    );
  return numbered(Object.keys(parts).filter((name) => name.includes('/worksheets/')))
    .map((name, index) => {
      const rows = [...xml(name).matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map(([, row]) => {
        const cells: string[] = [];
        for (const [, about, body = ''] of row.matchAll(/<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
          const at = letters(/ r="([A-Z]+)/.exec(about)?.[1] ?? '') - 1;
          const value = plain(/<(?:v|is)>([\s\S]*?)<\/(?:v|is)>/.exec(body)?.[1] ?? '');
          if (at >= 0 && at < 500)
            cells[at] = / t="s"/.test(about) ? (shared[Number(value)] ?? '') : value;
        }
        return Array.from(cells, (cell) => cell ?? '').join('\t');
      });
      return `[${titles[index] ?? 'Sheet ' + (index + 1)}]\n${rows.join('\n')}`;
    })
    .join('\n\n')
    .slice(0, maxText);
}

const ink = '#1b1b1b';
const quiet = '#6b6b6b';
const line = '#d9d9d9';
// The font has no arrows and pictographs, and would print empty boxes.
const signs: Readonly<Record<string, string>> = {
  '→': '->',
  '←': '<-',
  '⇒': '=>',
  '✓': '+',
  '✔': '+',
  '✅': '+',
  '✗': 'x',
  '✘': 'x',
  '❌': 'x',
};
const printable = (text: string) =>
  text
    .replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, name) => entity[name] ?? "'")
    .replace(
      /(?![©®™°№])[\p{So}\p{Extended_Pictographic}\u2190-\u21ff][\ufe0f\u200d]*/gu,
      (sign) => signs[sign.replace(/[\ufe0f\u200d]/g, '')] ?? '',
    );

function inline(tokens: readonly Token[] | undefined, style: object = {}): Content[] {
  return (tokens ?? []).flatMap((token): Content[] => {
    const inner = 'tokens' in token ? token.tokens : undefined;
    switch (token.type) {
      case 'strong':
        return inline(inner, { ...style, bold: true });
      case 'em':
        return inline(inner, { ...style, italics: true });
      case 'del':
        return inline(inner, { ...style, decoration: 'lineThrough' });
      case 'codespan':
        return [{ text: printable(token.text), ...style, background: '#efefef' }];
      case 'br':
        return ['\n'];
      case 'link':
        return inline(inner, {
          ...style,
          decoration: 'underline',
          decorationColor: '#9a9a9a',
          ...(/^(?:https?|mailto):/i.test(token.href) ? { link: token.href } : {}),
        });
      case 'image':
        return [{ text: printable(token.text), ...style, color: quiet }];
      default:
        return inner?.length
          ? inline(inner, style)
          : [{ text: printable('text' in token ? String(token.text) : token.raw), ...style }];
    }
  });
}

const headings = [
  { fontSize: 23, margin: [0, 0, 0, 12] },
  { fontSize: 16, margin: [0, 16, 0, 7] },
  { fontSize: 13, margin: [0, 12, 0, 5] },
  { fontSize: 11, margin: [0, 10, 0, 4] },
];
const boxed = (cell: Content, side: string, fill?: string): Content => ({
  table: { widths: ['*'], body: [[cell]] },
  layout: {
    hLineWidth: () => 0,
    vLineWidth: (index: number) => (side && index === 0 ? 2 : 0),
    vLineColor: () => side,
    paddingLeft: () => 11,
    paddingRight: () => 11,
    paddingTop: () => 6,
    paddingBottom: () => 6,
    fillColor: () => fill ?? null,
  },
  margin: [0, 3, 0, 9],
});

function table({ header, rows, align }: Tokens.Table): Content {
  const cell = (item: Tokens.TableCell, index: number, bold: boolean): Content => ({
    text: inline(item.tokens, bold ? { bold } : {}),
    alignment: align[index] ?? 'left',
  });
  return {
    table: {
      headerRows: 1,
      // The widest column takes what is left, the rest stay as wide as their words.
      widths: header.map((_, column) => {
        const long = Math.max(...[header, ...rows].map((row) => row[column]?.text.length ?? 0));
        return long > 18 ? '*' : 'auto';
      }),
      body: [
        header.map((item, index) => cell(item, index, true)),
        ...rows.map((row) => row.map((item, index) => cell(item, index, false))),
      ],
    },
    layout: {
      hLineWidth: (index: number) => (index === 0 ? 0 : index === 1 ? 1 : 0.5),
      hLineColor: (index: number) => (index === 1 ? '#8a8a8a' : line),
      vLineWidth: () => 0,
      paddingLeft: (index: number) => (index ? 9 : 0),
      paddingRight: () => 9,
      paddingTop: () => 6,
      paddingBottom: () => 5,
    },
    margin: [0, 4, 0, 12],
  };
}

function blocks(tokens: readonly Token[]): Content[] {
  return tokens.flatMap((token): Content[] => {
    switch (token.type) {
      case 'space':
      case 'def':
        return [];
      case 'heading':
        return [
          {
            text: inline(token.tokens, { bold: true }),
            ...headings[Math.min(token.depth, headings.length) - 1],
            lineHeight: 1.15,
            headlineLevel: token.depth,
          },
        ];
      case 'list': {
        const items = (token as Tokens.List).items.map((item): Content => {
          const body = blocks(item.tokens);
          const box = item.task ? (item.checked ? '[x] ' : '[ ] ') : '';
          return { stack: box ? [{ text: box, fontSize: 9 }, ...body] : body };
        });
        return [
          {
            ...(token.ordered ? { ol: items, start: Number(token.start) || 1 } : { ul: items }),
            markerColor: quiet,
            margin: [0, 0, 0, 7],
          },
        ];
      }
      case 'table':
        return [table(token as Tokens.Table)];
      case 'code':
        return [
          boxed(
            { text: printable(token.text), fontSize: 9, preserveLeadingSpaces: true },
            '',
            '#f4f4f4',
          ),
        ];
      case 'blockquote':
        return [boxed({ stack: blocks(token.tokens ?? []), color: '#444444' }, '#b5b5b5')];
      case 'hr':
        return [
          {
            canvas: [
              { type: 'line', x1: 0, y1: 0, x2: 483, y2: 0, lineWidth: 0.5, lineColor: line },
            ],
            margin: [0, 8, 0, 12],
          },
        ];
      case 'text':
        return [{ text: inline(token.tokens ?? [token]), margin: [0, 0, 0, 3] }];
      default:
        return [
          {
            text: inline('tokens' in token && token.tokens ? token.tokens : [token]),
            margin: [0, 0, 0, 8],
          },
        ];
    }
  });
}

/** Lays Markdown out on A4 pages. */
export async function makePdf(markdown: string, title: string): Promise<Uint8Array> {
  const definition: DocumentDefinition = {
    pageSize: 'A4',
    pageMargins: [56, 58, 56, 62],
    info: { title, creator: 'Maxelle' },
    content: blocks(marked.lexer(markdown)),
    defaultStyle: { font: 'Roboto', fontSize: 10.5, lineHeight: 1.32, color: ink },
    footer: (page, pages) => ({
      columns: [
        { text: printable(title), color: quiet, fontSize: 8 },
        { text: `${page} / ${pages}`, alignment: 'right', color: quiet, fontSize: 8, width: 50 },
      ],
      margin: [56, 26, 56, 0],
    }),
    // A heading never stays alone at the bottom of a page. One that ends the document stays.
    pageBreakBefore: (node, { getFollowingNodesOnPage, getNodesOnNextPage }) =>
      node.headlineLevel !== undefined &&
      getFollowingNodesOnPage().length === 0 &&
      getNodesOnNextPage().length > 0,
  };
  return new Uint8Array(await pdfMake.createPdf(definition).getBuffer());
}

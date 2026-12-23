// A scene as files other programs open.
import {
  dataParts,
  fonts,
  pageSvg,
  textSpans,
  type FontName,
  type Page,
  type Scene,
} from '@maxelle/core';
import { dataUrl, fontFile, loadSceneFonts, measureText, variants } from './fonts.js';
import { pptxBytes, type Picture } from './pptx.js';

/** 'svg-small' is an SVG without the fonts: a fraction of the size, and drawn with local ones. */
export type ExportFormat = 'pptx' | 'pdf' | 'png' | 'svg' | 'svg-small';
export interface ExportedFile {
  name: string;
  data: Uint8Array;
}
export interface ExportSource {
  title: string;
  image(id: string): Promise<Blob>;
}
export const exportFormats = (scene: Scene): ExportFormat[] =>
  scene.kind === 'slides'
    ? ['pptx', 'pdf', 'png', 'svg', 'svg-small']
    : ['png', 'svg', 'svg-small', 'pdf'];

const load = (url: string): Promise<HTMLImageElement> => {
  const image = new Image();
  image.src = url;
  return image.decode().then(() => image);
};

/** Formats that every program reads stay as they are, the others are drawn again as PNG. */
async function readable(blob: Blob): Promise<Blob> {
  if (/^image\/(png|jpeg|gif)$/.test(blob.type)) return blob;
  const image = await load(await dataUrl(blob));
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  canvas.getContext('2d')!.drawImage(image, 0, 0);
  return toPng(canvas);
}
const toPng = (canvas: HTMLCanvasElement): Promise<Blob> =>
  new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('The picture could not be made.'))),
      'image/png',
    ),
  );
const bytes = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

async function blobs(scene: Scene, source: ExportSource): Promise<Map<string, Blob>> {
  const found = new Map<string, Blob>();
  for (const page of scene.pages)
    for (const item of page.items)
      if (item.type === 'image' && !found.has(item.file)) {
        // A picture that is gone leaves its place marked and the rest is still exported.
        const blob = await source
          .image(item.file)
          .then(readable)
          .catch(() => undefined);
        if (blob) found.set(item.file, blob);
      }
  return found;
}

/** The faces a page uses, as they appear in it. */
function used(page: Page): Map<string, { font: FontName; variant: (typeof variants)[number] }> {
  const found = new Map<string, { font: FontName; variant: (typeof variants)[number] }>();
  const drawn = page.items.flatMap((item) =>
    item.type === 'table' || item.type === 'chart' ? dataParts(item, measureText) : [item],
  );
  for (const item of drawn)
    if (item.type === 'text')
      for (const span of [item, ...textSpans(item, 0, item.text.length)]) {
        const variant = variants.find((v) => v.bold === span.bold && v.italic === span.italic)!;
        found.set(item.font + variant.name, { font: item.font, variant });
      }
  return found;
}
async function fetched(font: FontName, variant: string): Promise<Blob> {
  const response = await fetch(new URL(fontFile(font, variant), document.baseURI));
  if (!response.ok) throw new Error('A font could not be read.');
  return response.blob();
}

/** A page that looks the same wherever it is opened: fonts and pictures are inside. */
async function standalone(
  scene: Scene,
  page: Page,
  images: ReadonlyMap<string, string>,
): Promise<string> {
  const faces = await Promise.all(
    [...used(page).values()].map(async ({ font, variant }) => {
      const url = await dataUrl(await fetched(font, variant.name));
      return `@font-face{font-family:'${fonts[font].family}';font-weight:${variant.bold ? 'bold' : 'normal'};font-style:${variant.italic ? 'italic' : 'normal'};src:url(${url})}`;
    }),
  );
  const options = { theme: scene.theme, measure: measureText, images, links: true };
  return pageSvg(page, options, faces.join(''));
}

async function png(svg: string, page: Page): Promise<Uint8Array> {
  const image = await load(await dataUrl(new Blob([svg], { type: 'image/svg+xml' })));
  const scale = Math.min(2, 8192 / page.width, 8192 / page.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(page.width * scale);
  canvas.height = Math.round(page.height * scale);
  const pen = canvas.getContext('2d')!;
  pen.drawImage(image, 0, 0, canvas.width, canvas.height);
  // WebKit reads the fonts inside a picture only after it was drawn once.
  await new Promise((resolve) => setTimeout(resolve, 150));
  pen.clearRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(image, 0, 0, canvas.width, canvas.height);
  return bytes(await toPng(canvas));
}

async function pdf(
  scene: Scene,
  images: ReadonlyMap<string, string>,
  title: string,
): Promise<Uint8Array> {
  const { default: maker } = await import('pdfmake/build/pdfmake.js');
  const files: Record<string, string> = {};
  const families: Record<string, Record<string, string>> = {};
  const wanted = new Set(
    scene.pages.flatMap((page) => [...used(page).values()].map(({ font }) => font)),
  );
  for (const font of wanted) {
    const names: Record<string, string> = {};
    for (const variant of variants) {
      const name = `${fonts[font].files}-${variant.name}.${fonts[font].ending}`;
      files[name] = (await dataUrl(await fetched(font, variant.name))).split(',')[1]!;
      names[
        { Regular: 'normal', Bold: 'bold', Italic: 'italics', BoldItalic: 'bolditalics' }[
          variant.name
        ]
      ] = name;
    }
    families[fonts[font].family] = names;
  }
  maker.addVirtualFileSystem(files);
  maker.addFonts(families);
  // Points are three quarters of a pixel.
  const content = scene.pages.map((page) => ({
    pageSize: { width: page.width * 0.75, height: page.height * 0.75 },
    pageMargins: [0, 0, 0, 0],
    section: [
      {
        svg: pageSvg(page, { theme: scene.theme, measure: measureText, images, links: true }),
        width: page.width * 0.75,
      },
    ],
  }));
  return new Uint8Array(
    await maker.createPdf({ content, info: { title, creator: 'Maxelle' } }).getBuffer(),
  );
}

const safe = (value: string) =>
  value
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '-')
    .trim()
    .slice(0, 80) || 'Untitled';

/** One file, or one for every page where the format holds only one. */
export async function exportScene(
  scene: Scene,
  format: ExportFormat,
  source: ExportSource,
): Promise<ExportedFile[]> {
  await loadSceneFonts();
  const title = safe(source.title);
  const kept = await blobs(scene, source);
  if (format === 'pptx') {
    const pictures = new Map<string, Picture>();
    for (const [id, blob] of kept)
      pictures.set(id, { data: await bytes(blob), type: blob.type.slice(6) });
    return [{ name: `${title}.pptx`, data: pptxBytes(scene, pictures) }];
  }
  const images = new Map<string, string>();
  for (const [id, blob] of kept) images.set(id, await dataUrl(blob));
  if (format === 'pdf')
    return [{ name: `${title}.pdf`, data: await pdf(scene, images, source.title) }];
  const files: ExportedFile[] = [];
  for (const [index, page] of scene.pages.entries()) {
    const part = scene.pages.length > 1 ? ` ${index + 1}` : '';
    const svg =
      format === 'svg-small'
        ? pageSvg(page, { theme: scene.theme, measure: measureText, images, links: true })
        : await standalone(scene, page, images);
    files.push({
      name: `${title}${part}.${format === 'png' ? 'png' : 'svg'}`,
      data: format === 'png' ? await png(svg, page) : new TextEncoder().encode(svg),
    });
  }
  return files;
}

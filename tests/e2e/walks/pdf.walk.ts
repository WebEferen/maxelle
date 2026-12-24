/** Every kind of document comes out as a PDF with its words in it. */
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { Page } from 'playwright';
import {
  blankScene,
  stringifyScene,
  writtenScene,
  type SceneKind,
} from '../../../packages/core/index.js';
import { blankWorkbook, openWorkbook } from '../../../apps/desktop/ui/sheet-xlsx.js';
import type { App } from '../harness/app.js';
import { webFile, wordFile } from '../harness/samples.js';
import { ready } from '../harness/seed.js';
import { walk } from '../harness/walk.js';
import { go } from './steps.js';

/** The editor of Word files asks for its pictures at an address the app's policy refuses. */
const refused = /^Refused to load blob:.*img-src/;

async function bring(page: Page, name: string, data: Uint8Array | string): Promise<void> {
  await go(page, 'Documents');
  await page.getByRole('button', { name: 'New document' }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: /^Open a file/ }).click();
  await (
    await chooser
  ).setFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(data) });
  await page.locator('#document-pane:not([data-loading]) header').waitFor();
}

async function exported(app: App, name: string) {
  const { page } = app;
  await page.locator('#document-pane:not([data-loading])').waitFor();
  await page.screenshot({ path: `.build/scratch/${name}-screen.png` });
  await page.getByRole('button', { name: 'Export' }).click();
  const items = await page.getByRole('menuitem').allInnerTexts();
  await page.getByRole('menuitem', { name: 'PDF', exact: true }).click();
  const title = name[0]!.toUpperCase() + name.slice(1);
  await page.getByText(`Exported ${title}.pdf.`).waitFor({ timeout: 60_000 });
  const document = app.workspace().documents!.find((entry) => entry.title === title)!;
  const file = await app.api('GET', `/v1/files/${document.exports![0]}`);
  const data = Buffer.from(String(file.data), 'base64');
  await writeFile(`.build/scratch/${name}.pdf`, data);
  console.log(`${name}.pdf: ${data.length} bytes`);
  return { items: items.map((item) => item.trim()), ...(await read(name, data)) };
}

/** The words of each page, and a picture of it to look at. */
async function read(name: string, data: Buffer) {
  const task = getDocument({ data: new Uint8Array(data) });
  const pdf = await task.promise;
  const pages: string[] = [];
  const sizes: number[][] = [];
  const links: string[] = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const { items } = await page.getTextContent();
    pages.push(
      items
        .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
        .join('')
        .replace(/\s+/g, ' '),
    );
    for (const note of await page.getAnnotations()) if (note.url) links.push(String(note.url));
    const viewport = page.getViewport({ scale: 1.4 });
    sizes.push([Math.round(viewport.width / 1.4), Math.round(viewport.height / 1.4)]);
    const factory = pdf.canvasFactory as {
      create(
        width: number,
        height: number,
      ): { canvas: HTMLCanvasElement & { toBuffer(type: string): Buffer } };
    };
    const { canvas } = factory.create(viewport.width, viewport.height);
    await page.render({ canvas, viewport }).promise;
    if (number <= 6)
      await writeFile(`.build/scratch/${name}-${number}.png`, canvas.toBuffer('image/png'));
  }
  await task.destroy();
  return { pages, sizes, links, text: pages.join(' ') };
}

const has = (text: string, ...words: string[]) => {
  for (const word of words) assert.ok(text.includes(word), `No “${word}” in: ${text}`);
};

walk('a Word document becomes a PDF with the pages of the editor', async (open) => {
  await mkdir('.build/scratch', { recursive: true });
  const app = await open({ workspace: ready() });
  await bring(app.page, 'Word.docx', wordFile());
  await app.page.locator('.docx-page').nth(1).waitFor({ state: 'attached' });
  const shown = await app.page.locator('#document-pane .docx-page').count();
  const made = await exported(app, 'word');
  assert.deepEqual(made.items.slice(0, 2), ['Word file', 'PDF']);
  assert.equal(made.pages.length, shown);
  assert.deepEqual(made.sizes[0], [595, 842]);
  has(made.pages[0]!, 'Plan wyjazdu: Łódź i Gdańsk', 'Zarezerwować pociąg', '1 200 zł', 'Miasto');
  has(made.pages[0]!, 'Maxelle: nagłówek dokumentu', 'Strona 1 z 2', 'Zażółć gęślą jaźń');
  has(made.pages[1]!, 'Strona 2 z 2', 'Koniec dokumentu.');
  has(made.text, ...Array.from({ length: 22 }, (_, at) => `Akapit ${at + 1}.`));
  assert.deepEqual([...new Set(made.links)], ['https://example.com/plan']);
  app.errors.splice(0, Infinity, ...app.errors.filter((error) => !refused.test(error)));
});

walk('a spreadsheet becomes a PDF with what its formulas give', async (open) => {
  const workbook = openWorkbook(blankWorkbook());
  const { book } = workbook;
  const sheet = book.sheets[0]!;
  const heads = ['Miejscowość', 'Ilość', 'Cena', 'Razem'];
  const months = Array.from({ length: 10 }, (_, at) => `Miesiąc ${at + 1}`);
  [...heads, ...months].forEach((value, col) => {
    book.write(sheet, 0, col, { value });
    book.look(sheet, 0, col, { bold: true });
  });
  ['Łódź', 'Gdańsk', 'Wrocław'].forEach((city, at) => {
    const row = at + 1;
    book.write(sheet, row, 0, { value: city });
    book.write(sheet, row, 1, { value: at + 2 });
    book.write(sheet, row, 2, { value: 1250.5, format: 'amount' });
    book.write(sheet, row, 3, { formula: `B${row + 1}*C${row + 1}`, format: 'amount' });
    months.forEach((_, month) => book.write(sheet, row, 4 + month, { value: (month + 1) * row }));
  });
  book.width(sheet, 0, 160);
  const second = book.addSheet('Notatki');
  book.write(second, 0, 0, { value: 'Żółw w drugim arkuszu' });
  const data = await workbook.save();
  book.close();

  const app = await open({ workspace: ready() });
  await bring(app.page, 'Sheet.xlsx', data);
  const made = await exported(app, 'sheet');
  assert.deepEqual(made.items.slice(0, 2), ['Excel file', 'PDF']);
  has(made.pages[0]!, 'Sheet1', 'Miejscowość', 'Łódź', '2,501.00', '5,002.00');
  has(made.pages.at(-1)!, 'Notatki', 'Żółw w drugim arkuszu');
  has(made.text, 'Miesiąc 10');
  assert.ok(made.pages.length >= 3, 'A wide sheet goes over more than one page.');
  assert.deepEqual(made.sizes[0], [842, 595]);
});

walk('a web page becomes a PDF without running or loading anything', async (open) => {
  const app = await open({ workspace: ready() });
  const asked: string[] = [];
  app.page.on('request', (request) => {
    if (request.url().includes('nowhere.invalid')) asked.push(request.url());
  });
  const hostile = `<meta http-equiv="refresh" content="0;url=https://nowhere.invalid/refresh"><link rel="preconnect" href="https://nowhere.invalid"><img src="https://nowhere.invalid/x.png" onerror="parent.ran=1"><iframe srcdoc="<script>parent.parent.ran=1</script>"></iframe><style>@import url(https://nowhere.invalid/a.css);</style><script>parent.ran=1</script>`;
  await bring(app.page, 'Web.html', webFile.replace('</body>', `${hostile}</body>`));
  const made = await exported(app, 'web');
  assert.deepEqual(made.items.slice(0, 2), ['HTML file', 'PDF']);
  assert.equal(await app.page.evaluate(() => (window as { ran?: number }).ran), undefined);
  assert.deepEqual(asked, []);
  assert.ok(made.pages.length >= 2);
  has(made.text, 'Oferta na źródła światła', 'Zażółć gęślą jaźń', 'Nowość:', 'Żarówka numer 34');
  has(made.text, 'Szybką dostawę', 'Produkt', 'Pełna oferta');
  assert.ok(!made.text.includes('SCRIPT RAN'));
  for (let at = 1; at <= 34; at++)
    assert.equal(made.pages.filter((page) => page.includes(`numer ${at} `)).length, 1, `${at}`);
  assert.ok(made.links.includes('https://example.com/oferta'));
  // What the preview's policy refuses to load is said on the console.
  app.errors.splice(
    0,
    Infinity,
    ...app.errors.filter((error) => !/nowhere\.invalid|sandbox/i.test(error)),
  );
});

walk('text, presentation and canvas documents become a PDF', async (open) => {
  const app = await open({ workspace: ready() });
  await bring(
    app.page,
    'Text.md',
    '# Zażółć\n\n- gęślą jaźń\n\n| A | B |\n|---|---|\n| Łódź | 2 |\n',
  );
  const text = await exported(app, 'text');
  assert.deepEqual(text.items.slice(0, 2), ['Markdown file', 'PDF']);
  has(text.text, 'Zażółć', 'gęślą jaźń', 'Łódź');
  const scene = (kind: SceneKind) => {
    const written = writtenScene(
      kind,
      '[{"op":"layout","page":1,"layout":"title","title":"Zażółć gęślą jaźń"}]',
    );
    return stringifyScene(written?.scene ?? blankScene(kind));
  };
  await bring(app.page, 'Slides.maxslides', scene('slides'));
  const slides = await exported(app, 'slides');
  assert.equal(slides.items[1], 'PDF');
  assert.equal(slides.pages.length, 1);
  has(slides.text, 'Zażółć gęślą jaźń');
  await bring(app.page, 'Canvas.maxcanvas', scene('canvas'));
  const canvas = await exported(app, 'canvas');
  assert.ok(canvas.items.includes('PDF'));
  assert.equal(canvas.pages.length, 1);
});

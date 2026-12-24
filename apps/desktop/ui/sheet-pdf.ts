// A spreadsheet as PDF tables. Loaded only when exporting.
import pdfMake from 'pdfmake/build/pdfmake.js';
import type { Content } from 'pdfmake/build/pdfmake.js';
import { symbols } from './documents.js';
import { embed } from './page-pdf.js';
import { displayed, filled, keyOf, type Book, type Sheet } from './sheet-book.js';

// Laying out takes a few seconds for this many cells and cannot be paused.
const mostCells = 100_000;
const margin = 36;
const portrait = { width: 595.28, height: 841.89 };
/** What the lines and the space inside a cell add to its width. */
const around = 8.5;
const screenColumn = 96;

/** The columns of each page, as many as fit side by side. */
function split(widths: readonly number[], room: number): number[][] {
  const groups: number[][] = [[]];
  let taken = 0;
  widths.forEach((width, col) => {
    if (taken && taken + width + around > room) {
      groups.push([]);
      taken = 0;
    }
    groups.at(-1)!.push(col);
    taken += width + around;
  });
  return groups;
}

function pages(book: Book, sheet: Sheet, rows: number, cols: number): Content[] {
  const widths = Array.from(
    { length: cols },
    (_, col) => (sheet.widths.get(col) ?? screenColumn) * 0.75,
  );
  const total = widths.reduce((sum, width) => sum + width + around, 0);
  const wide = total > portrait.width - margin * 2;
  const room = (wide ? portrait.height : portrait.width) - margin * 2 - 1;
  const clamped = widths.map((width) => Math.min(width, room - around));
  return split(clamped, room).map((group) => ({
    pageOrientation: wide ? 'landscape' : 'portrait',
    pageSize: 'A4',
    pageMargins: [margin, margin, margin, margin],
    section: [
      { text: symbols(sheet.name), bold: true, fontSize: 12, margin: [0, 0, 0, 8] },
      {
        table: {
          dontBreakRows: true,
          widths: group.map((col) => clamped[col]!),
          body: Array.from({ length: rows }, (_, row) =>
            group.map((col) => {
              const cell = sheet.cells.get(keyOf(row, col));
              const value = filled(cell) ? book.value(sheet, row, col) : undefined;
              return {
                text: symbols(displayed(value, cell?.format)) || ' ',
                alignment:
                  typeof value === 'number'
                    ? 'right'
                    : typeof value === 'boolean'
                      ? 'center'
                      : 'left',
                bold: !!cell?.bold,
                italics: !!cell?.italic,
              };
            }),
          ),
        },
        layout: {
          hLineWidth: () => 0.5,
          vLineWidth: () => 0.5,
          hLineColor: () => '#c4c4c4',
          vLineColor: () => '#c4c4c4',
          paddingLeft: () => 4,
          paddingRight: () => 4,
          paddingTop: () => 2,
          paddingBottom: () => 2,
        },
      },
    ],
  }));
}

export async function sheetPdf(book: Book, title: string): Promise<Uint8Array> {
  const sheets = book.sheets
    .map((sheet) => ({ sheet, ...book.used(sheet) }))
    .filter(({ rows }) => rows);
  if (sheets.reduce((sum, { rows, cols }) => sum + rows * cols, 0) > mostCells)
    throw new Error('This spreadsheet is too large for a PDF.');
  const content: Content[] = [];
  for (const { sheet, rows, cols } of sheets) {
    // Lets the app breathe between sheets.
    await new Promise((resolve) => setTimeout(resolve));
    content.push(...pages(book, sheet, rows, cols));
  }
  await embed(['LiberationSans']);
  return new Uint8Array(
    await pdfMake
      .createPdf({
        content: content.length ? content : ['The sheet is empty.'],
        pageSize: 'A4',
        pageMargins: [margin, margin, margin, margin],
        info: { title, creator: 'Maxelle' },
        defaultStyle: { font: 'LiberationSans', fontSize: 9 },
      })
      .getBuffer(),
  );
}

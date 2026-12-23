/** Small true pictures of documents, only to look at. */
import { renderMarkdown } from '../markdown.js';
import { escapeText as e } from '../view-helpers.js';
import { staticPage } from '../web-frame.js';

/** A page of a document, only to look at. Long ones show their start. */
export const paper = (text: string): string =>
  `<div class="paper" inert aria-hidden="true"><div class="msg-body">${renderMarkdown(text, 'paper')}</div></div>`;

/** Rows of a CSV file, with quoted cells. Commas, semicolons or tabs, whichever comes first most. */
export function csvRows(text: string, most = 301): string[][] {
  const head = text.split('\n', 1)[0];
  const count = (mark: string) => head.split(mark).length;
  const mark = [',', ';', '\t'].reduce((a, b) => (count(b) > count(a) ? b : a));
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length && rows.length <= most; index++) {
    const letter = text[index];
    if (quoted) {
      if (letter !== '"') cell += letter;
      else if (text[index + 1] === '"') cell += text[++index];
      else quoted = false;
    } else if (letter === '"' && !cell) quoted = true;
    else if (letter === mark || letter === '\n') {
      rows[rows.length - 1].push(cell.replace(/\r$/, ''));
      cell = '';
      if (letter === '\n') rows.push([]);
    } else cell += letter;
  }
  rows[rows.length - 1].push(cell);
  return rows.filter((row) => row.some((value) => value.trim()));
}

/** The first cells of a spreadsheet, only to look at. */
export function miniSheet(text: string): string {
  const lines = text.replace(/^\ufeff/, '').slice(0, 4000);
  const rows = lines.startsWith('[')
    ? lines
        .split('\n\n')[0]!
        .split('\n')
        .slice(1)
        .map((line) => line.split('\t'))
    : csvRows(lines, 12);
  const cells = Array.from({ length: 12 }, (_, row) =>
    Array.from({ length: 4 }, (_, col) => `<i>${e((rows[row]?.[col] ?? '').slice(0, 24))}</i>`),
  );
  return `<div class="paper mini-sheet" inert aria-hidden="true"><div>${cells.flat().join('')}</div></div>`;
}

/** The page itself in small, without its scripts. */
export const webCard = (html: string): string =>
  `<div class="paper web-card" inert aria-hidden="true"><iframe sandbox="" tabindex="-1" loading="lazy" title="Preview" srcdoc="${e(staticPage(html.slice(0, 100_000)))}"></iframe></div>`;

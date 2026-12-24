import { findHits, hideSwaps, restoreSwaps, type Candidate, type HiddenEntry } from '@maxelle/core';
import type { FileUnit } from '../anonymise-files.js';
import { action, button, escapeText as e, toggle } from '../view-helpers.js';

export const hiddenCount = (candidates: readonly Candidate[]): string =>
  candidates.length
    ? `Hidden ${candidates.filter(({ hidden }) => hidden).length} of ${candidates.length}`
    : 'Nothing found yet';

/** The text of a document, a heading for each place and a line for each paragraph or row. */
function textOf(units: readonly FileUnit[], words: (text: string) => string): string {
  let where = '';
  let row: number | undefined;
  let html = '';
  for (const unit of units) {
    const same = unit.row !== undefined && unit.row === row && unit.where === where;
    if (unit.where !== where) html += `${where ? '</p>' : ''}<h3>${e(unit.where)}</h3><p>`;
    else html += same ? '\t' : '</p><p>';
    where = unit.where;
    row = unit.row;
    const text = words(unit.text);
    html += unit.row === undefined ? text : `<span class="pd-cell">${text}</span>`;
  }
  return html ? html + '</p>' : '<p class="muted">There is no text here.</p>';
}

function marked(
  text: string,
  hits: { start: number; end: number; to: string }[],
  mark: (value: string, to: string) => string,
): string {
  let html = '';
  let done = 0;
  for (const { start, end, to } of hits) {
    html += e(text.slice(done, start)) + mark(text.slice(start, end), to);
    done = end;
  }
  return html + e(text.slice(done));
}

/** Every value of the list is marked, the hidden ones and the kept ones. */
export function reviewText(units: readonly FileUnit[], candidates: readonly Candidate[]): string {
  const swaps = hideSwaps(candidates.map((item) => ({ ...item, hidden: true }))).map(
    (swap, index) => ({ ...swap, to: String(index) }),
  );
  return textOf(units, (text) =>
    marked(text, findHits(text, swaps), (value, index) => {
      const { hidden, replacement } = candidates[Number(index)]!;
      return `<button type="button" class="pd-mark" data-action="anonymise-mark" data-id="${index}" aria-pressed="${hidden}"><span class="pd-value">${e(value)}</span> <span class="pd-as">${hidden ? e(replacement) : 'kept'}</span></button>`;
    }),
  );
}

export const realText = (units: readonly FileUnit[], table: readonly HiddenEntry[]): string =>
  textOf(units, (text) =>
    marked(
      text,
      findHits(text, restoreSwaps(table)),
      (_, value) => `<mark class="pd-real">${e(value)}</mark>`,
    ),
  );

/** What read the text: the rules alone, the rules and the model, or the model failed. */
export type ReadBy = 'rules' | 'model' | 'failed';

const readNotes: Record<ReadBy, string> = {
  rules:
    'Rules do not find names, companies or streets: select them and hide them. Nothing finds everything, so read the text through.',
  model:
    'Rules and a model on this computer read this. A model can miss names and other things, so read the text through and select what is left.',
  failed:
    'The model on this computer could not read this, so only the rules were used. They do not find names, companies or streets: select those and hide them.',
};

export const readingView = (done: number): string =>
  `<div class="pd-review"><p role="status">The model on this computer is reading the document, ${Math.round(done * 100)}% done.</p>` +
  `<div class="actions">${action('close', 'Cancel', { variant: 'ghost', className: '' })}</div></div>`;

export function reviewView(
  units: readonly FileUnit[],
  candidates: readonly Candidate[],
  offerShare: boolean,
  readBy: ReadBy,
): string {
  const share = offerShare
    ? `<div class="pd-share">${toggle({ label: 'Share the copy with agents in place of the original', attrs: { id: 'pd-share' } })}</div>`
    : '';
  return (
    '<div class="pd-review">' +
    `<p class="small muted">${readNotes[readBy]}</p>` +
    (readBy === 'rules'
      ? `<p class="small muted pd-offer">A model on this computer finds names too. ${action('anonymise-model', 'Download it in Settings', { variant: 'ghost', className: '' })}</p>`
      : '') +
    `<div class="pd-bar"><strong class="pd-count" role="status">${hiddenCount(candidates)}</strong>${action('anonymise-all', 'Hide all', { variant: 'ghost', className: '' })}${action('anonymise-none', 'Keep all', { variant: 'ghost', className: '' })}</div>` +
    `<form id="anonymise-add" class="pd-add"><input type="text" name="words" aria-label="Words to hide" placeholder="Select text below, or type it here" autocomplete="off" spellcheck="false" maxlength="500">${button({ label: 'Hide selection', type: 'submit' })}</form>` +
    `<div class="pd-text" tabindex="0" role="region" aria-label="Text of the document">${reviewText(units, candidates)}</div>` +
    '<p class="small muted">The copy leaves out author names, document properties, change history and attachments. Pictures stay, and words inside them are not read.</p>' +
    share +
    `<div class="actions">${action('close', 'Cancel', { variant: 'ghost', className: '' })}${action('anonymise-make', 'Make the copy', { className: 'primary', disabled: !candidates.some(({ hidden }) => hidden) })}</div></div>`
  );
}

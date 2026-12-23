import {
  fileKind,
  fileTypes,
  isPicture,
  type DiffLine,
  type FileChange,
  type FileInProgress,
  type MessageFile,
} from '@maxelle/core';
import { button, icon } from '@maxelle/design-system';
import type { Attached, Look } from '../files.js';
import { renderMarkdown } from '../markdown.js';
import { action as btn, escapeText as e } from '../view-helpers.js';

const kinds: Readonly<Record<string, string>> = {
  jpeg: 'JPG',
  md: 'Markdown',
  txt: 'Text',
  docx: 'Word',
  xlsx: 'Excel',
  pptx: 'PowerPoint',
};
export const kindName = (name: string): string => {
  const kind = fileKind(name) ?? '';
  return kinds[kind] ?? kind.toUpperCase();
};
export function sizeText(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  return bytes < 1_048_576
    ? Math.round(bytes / 1024) + ' KB'
    : (bytes / 1_048_576).toFixed(1) + ' MB';
}
const system = typeof navigator === 'undefined' ? '' : navigator.platform;
export const revealLabel = /Mac/.test(system)
  ? 'Show in Finder'
  : /Win/.test(system)
    ? 'Show in Explorer'
    : 'Show in folder';

const cover = (name: string, thumb: string) =>
  thumb
    ? `<img src="data:image/jpeg;base64,${e(thumb)}" alt="" draggable="false">`
    : `<span class="file-kind">${e((fileKind(name) ?? '').toUpperCase())}</span>`;

export function changeText({ added, removed }: FileChange): string {
  if (!added && !removed) return 'No changes';
  return [added && `${added} added`, removed && `${removed} removed`]
    .filter(Boolean)
    .join(', ')
    .replace(/ /, added + removed === 1 ? ' line ' : ' lines ');
}

const small = (
  command: string,
  id: string,
  label: string,
  name: string,
  pictogram: 'plus' | 'open',
) =>
  button({
    variant: 'icon',
    icon: icon(pictogram),
    attrs: {
      'data-action': command,
      'data-id': id,
      'aria-label': `${label}: ${name}`,
      title: label,
    },
  });

function card(file: MessageFile, look: Look | undefined): string {
  const { id, name, size, change } = file;
  if (look?.missing)
    return `<li class="file-card is-missing"><span class="file-open"><span class="file-cover">${cover(name, '')}</span><span class="file-copy"><strong>${e(name)}</strong><small>On another computer</small></span></span></li>`;
  if (isPicture(name))
    return `<li class="file-shot"><button type="button" data-action="file-preview" data-id="${e(id)}" aria-haspopup="dialog" aria-label="Preview ${e(name)}">${look ? cover(name, look.thumb) : ''}</button></li>`;
  if (['docx', 'xlsx', 'csv'].includes(fileKind(name) ?? '')) return editorCard(file, look);
  return `<li class="file-card"><button type="button" class="file-open" data-action="${change ? 'file-changes' : 'file-preview'}" data-id="${e(id)}" aria-haspopup="dialog" title="${change ? 'See what changed' : 'Preview'}"><span class="file-cover">${cover(name, look?.thumb ?? '')}</span><span class="file-copy"><strong>${e(name)}</strong><small>${e(change ? changeText(change) : `${kindName(name)}, ${sizeText(size)}`)}</small></span></button>${small('file-add', id, 'Add to chat', name, 'plus')}${small('file-reveal', id, revealLabel, name, 'open')}</li>`;
}

/** A page of a document, only to look at. Long ones show their start. */
export const paper = (text: string): string =>
  `<div class="paper" inert aria-hidden="true"><div class="msg-body">${renderMarkdown(text, 'paper')}</div></div>`;
const pageText = (text: string) => (text.length > 2400 ? text.slice(0, 2400) + '…' : text);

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

/** Opens in the editor of the app. A change to a document that is already here stays one line. */
function editorCard({ id, name, change }: MessageFile, look: Look | undefined): string {
  const sheet = fileKind(name) !== 'docx';
  const title = name.replace(/\.(docx|xlsx|csv)$/i, '');
  const about = change ? changeText(change) : sheet ? 'Spreadsheet' : 'Word document';
  const open = `<button type="button" class="file-open" data-action="document-file" data-id="${e(id)}" title="Open"><span class="file-cover" aria-hidden="true">${cover(name, '')}</span><span class="file-copy"><strong>${e(title)}</strong><small>${e(about)}</small></span></button>${small('file-reveal', id, revealLabel, name, 'open')}`;
  return change || !look?.text
    ? `<li class="file-card">${open}</li>`
    : `<li class="file-card word-card">${sheet ? miniSheet(look.text) : paper(pageText(look.text))}<div class="word-foot">${open}</div></li>`;
}

export const fileCards = (
  files: readonly MessageFile[] | undefined,
  look: ((id: string) => Look | undefined) | undefined,
): string =>
  files?.length && look
    ? `<ul class="file-list" aria-label="Files">${files.map((file) => card(file, look(file.id))).join('')}</ul>`
    : '';

/** Holds the place of a file while an agent still writes it. */
export const ghostCards = (files: readonly FileInProgress[]): string =>
  files.length
    ? `<ul class="file-list">${files
        .map(
          ({ name, words, done, content }) =>
            `<li class="file-card is-ghost${fileKind(name) === 'docx' ? ' word-card' : ''}">${fileKind(name) === 'docx' ? paper(content.slice(-2400)) : ''}<span class="file-open"><span class="file-cover ghost"><i></i><i></i><i></i><i></i></span><span class="file-copy"><strong>${e(name)}</strong><small>${done ? 'Laying it out…' : words ? `Writing, ${words} ${words === 1 ? 'word' : 'words'}` : 'Writing…'}</small></span><i class="ghost-spin"></i></span></li>`,
        )
        .join('')}</ul>`
    : '';

/** Files waiting in a message box. */
export function fileTray(
  items: readonly Attached[],
  look: (id: string) => Look | undefined,
): string {
  if (!items.length) return '';
  const row = ({ key, name, state, problem, file }: Attached) => {
    const thumb = file ? (look(file.id)?.thumb ?? '') : '';
    const about = state === 'reading' ? 'Reading…' : state === 'failed' ? problem : kindName(name);
    return `<li class="tray-file" data-state="${state}"${problem ? ` title="${e(problem)}"` : ''}><span class="file-cover">${cover(name, thumb)}</span><span class="file-copy"><strong>${e(name)}</strong><small>${e(about)}</small></span>${button(
      {
        variant: 'icon',
        icon: icon('close'),
        attrs: {
          'data-action': 'file-drop',
          'data-id': key,
          'aria-label': 'Remove ' + name,
          title: 'Remove',
        },
      },
    )}</li>`;
  };
  return `<ul class="file-tray" aria-label="Attached files">${items.map(row).join('')}</ul>`;
}

export type FileSide = 'preview' | 'changes';
export const fileWindow = (
  { id, name, size, change }: MessageFile,
  side: FileSide = 'preview',
): string =>
  `<div class="file-view" data-id="${e(id)}"><p class="small muted">${e(`${kindName(name)}, ${sizeText(size)}`)}</p>${change ? `<div class="file-sides" role="group" aria-label="What to show">${sideButton(id, 'preview', 'Document', side)}${sideButton(id, 'changes', 'Changes', side)}<span class="small muted">${e(changeText(change))}</span></div>` : ''}<div class="file-pages" tabindex="0" role="group" aria-label="Content of ${e(name)}"><p class="file-wait" role="status">Opening…</p></div><div class="actions">${btn('file-add', 'Add to chat', { id })}${btn('file-reveal', revealLabel, { id })}${btn('file-open', 'Open', { id, className: 'primary' })}</div></div>`;

const sideButton = (id: string, side: FileSide, label: string, shown: FileSide) =>
  button({
    label,
    variant: 'ghost',
    className: 'choice',
    attrs: {
      'data-action': 'file-' + side,
      'data-id': id,
      'aria-pressed': String(side === shown),
    },
  });

const around = 3;
const marks = { same: '', added: '+', removed: '−' } as const;
const spoken = { same: '', added: 'Added: ', removed: 'Removed: ' } as const;
/** Changed lines with a few around them. Longer stretches in between are only counted. */
export function changeView(lines: readonly DiffLine[]): string {
  if (lines.every((line) => line.kind === 'same'))
    return '<p class="file-wait">This version says the same as the one before.</p>';
  const near = new Set<number>();
  lines.forEach((line, index) => {
    if (line.kind !== 'same')
      for (let at = index - around; at <= index + around; at++) near.add(at);
  });
  const rows: string[] = [];
  let hidden = 0;
  const gap = () => {
    if (hidden)
      rows.push(`<li class="diff-gap">${hidden} unchanged ${hidden === 1 ? 'line' : 'lines'}</li>`);
    hidden = 0;
  };
  lines.forEach(({ kind, text }, index) => {
    if (!near.has(index)) return hidden++;
    gap();
    rows.push(
      `<li data-kind="${kind}"><i aria-hidden="true">${marks[kind]}</i><span>${kind === 'same' ? '' : `<span class="sr-only">${spoken[kind]}</span>`}${e(text) || '&nbsp;'}</span></li>`,
    );
  });
  gap();
  return `<ol class="file-diff">${rows.join('')}</ol>`;
}

const maxRows = 300;
/** Rows of a CSV file, with quoted cells. Commas, semicolons or tabs, whichever comes first most. */
export function csvRows(text: string, most = maxRows + 1): string[][] {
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
function grid(rows: readonly string[][]): string {
  const [head = [], ...rest] = rows;
  const line = (row: readonly string[], tag: 'th' | 'td') =>
    `<tr>${row.map((value) => `<${tag}${tag === 'th' ? ' scope="col"' : ''}>${e(value)}</${tag}>`).join('')}</tr>`;
  return `<table class="file-table"><thead>${line(head, 'th')}</thead><tbody>${rest
    .slice(0, maxRows)
    .map((row) => line(row, 'td'))
    .join(
      '',
    )}</tbody></table>${rest.length > maxRows ? '<p class="small muted">Open the file to see the rest.</p>' : ''}`;
}

/** Everything but PDF, which is drawn page by page. */
export function fileBody(file: MessageFile, data: string, text: string): string {
  const kind = fileKind(file.name) ?? 'txt';
  if (isPicture(file.name))
    return `<img class="file-picture" src="data:${fileTypes[kind]};base64,${e(data)}" alt="${e(file.name)}">`;
  if (!text.trim()) return '<p class="file-wait">This file is empty.</p>';
  if (kind === 'csv') return grid(csvRows(text.replace(/^\ufeff/, '')));
  if (kind === 'xlsx')
    return text
      .split(/\n\n(?=\[)/)
      .map((sheet) => {
        const [title, ...rows] = sheet.split('\n');
        return `<h3>${e(title.slice(1, -1))}</h3>${grid(rows.map((row) => row.split('\t')))}`;
      })
      .join('');
  return kind === 'md'
    ? `<div class="file-paper msg-body">${renderMarkdown(text, 'file')}</div>`
    : `<div class="file-paper file-plain">${e(text)}</div>`;
}

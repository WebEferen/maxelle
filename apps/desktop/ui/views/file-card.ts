import { fileKind, fileTypes, isPicture, type MessageFile } from '@maxelle/core';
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
    : `<span class="file-kind">${e(kindName(name))}</span>`;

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
  const { id, name, size } = file;
  if (look?.missing)
    return `<li class="file-card is-missing"><span class="file-open"><span class="file-cover">${cover(name, '')}</span><span class="file-copy"><strong>${e(name)}</strong><small>On another computer</small></span></span></li>`;
  if (isPicture(name))
    return `<li class="file-shot"><button type="button" data-action="file-preview" data-id="${e(id)}" aria-haspopup="dialog" aria-label="Preview ${e(name)}">${look ? cover(name, look.thumb) : ''}</button></li>`;
  return `<li class="file-card"><button type="button" class="file-open" data-action="file-preview" data-id="${e(id)}" aria-haspopup="dialog" title="Preview"><span class="file-cover">${cover(name, look?.thumb ?? '')}</span><span class="file-copy"><strong>${e(name)}</strong><small>${e(`${kindName(name)}, ${sizeText(size)}`)}</small></span></button>${small('file-add', id, 'Add to chat', name, 'plus')}${small('file-reveal', id, revealLabel, name, 'open')}</li>`;
}

export const fileCards = (
  files: readonly MessageFile[] | undefined,
  look: ((id: string) => Look | undefined) | undefined,
): string =>
  files?.length && look
    ? `<ul class="file-list" aria-label="Files">${files.map((file) => card(file, look(file.id))).join('')}</ul>`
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

export const fileWindow = ({ id, name, size }: MessageFile): string =>
  `<div class="file-view" data-id="${e(id)}"><p class="small muted">${e(`${kindName(name)}, ${sizeText(size)}`)}</p><div class="file-pages" tabindex="0" role="group" aria-label="Content of ${e(name)}"><p class="file-wait" role="status">Opening…</p></div><div class="actions">${btn('file-add', 'Add to chat', { id })}${btn('file-reveal', revealLabel, { id })}${btn('file-open', 'Open', { id, className: 'primary' })}</div></div>`;

const maxRows = 300;
/** Rows of a CSV file, with quoted cells. Commas, semicolons or tabs, whichever comes first most. */
export function csvRows(text: string): string[][] {
  const head = text.split('\n', 1)[0];
  const count = (mark: string) => head.split(mark).length;
  const mark = [',', ';', '\t'].reduce((a, b) => (count(b) > count(a) ? b : a));
  const rows: string[][] = [[]];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length && rows.length <= maxRows + 1; index++) {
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

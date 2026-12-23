import { newestVersion, type WorkDocument, type Workspace } from '@maxelle/core';
import { button, icon, menu, select, type IconName } from '@maxelle/design-system';
import type { Look } from '../files.js';
import { relativeTime } from '../relative-time.js';
import type { OpenDocument } from '../desk.js';
import type { Tool } from '../writer.js';
import { action as btn, escapeText as e } from '../view-helpers.js';
import { paper, revealLabel } from './file-card.js';
import { findAgent, studioHead } from './shared.js';

const empty = (text: string) => `<p class="empty">${e(text)}</p>`;

const when = (at: string, now: Date) => {
  const text = relativeTime(at, now);
  return text === 'now' ? 'Just now' : text;
};
const authorOf = (state: Workspace, by: string) =>
  by ? (findAgent(state, by)?.name ?? 'An agent') : 'You';

const changedAt = (document: WorkDocument) => Date.parse(newestVersion(document).at);

function documentCard(
  state: Workspace,
  document: WorkDocument,
  look: Look | undefined,
  now: Date,
): string {
  const { id, title } = document;
  const { at, by } = newestVersion(document);
  const about = look?.missing
    ? 'On another computer'
    : `${authorOf(state, by)}, ${relativeTime(at, now)}`;
  return `<li class="doc-card" data-key="doc:${e(id)}">${paper((look?.text ?? '').slice(0, 2400))}<button type="button" class="doc-open" data-action="document-open" data-id="${e(id)}"><strong>${e(title)}</strong><span>${e(about)}</span></button>${menu(
    {
      label: '',
      icon: icon('more'),
      className: 'doc-menu',
      attrs: { 'aria-label': 'Options for ' + title },
      items: [
        { label: revealLabel, action: 'document-reveal', id },
        { label: 'Delete', action: 'document-delete', id },
      ],
    },
  )}</li>`;
}

export function documentsView(
  state: Workspace,
  look: ((id: string) => Look | undefined) | undefined,
  native: boolean,
  now = new Date(),
): string {
  const documents = [...(state.documents ?? [])].sort((a, b) => changedAt(b) - changedAt(a));
  return `<section class="page studio-page doc-page">${studioHead(
    'Documents',
    native
      ? `<div class="doc-new">${btn('document-import', 'Open a file', { className: 'ghost' })}${btn('document-new', 'New document', { className: 'studio-cta', pictogram: 'plus' })}</div>`
      : '',
  )}<p class="page-lead">Write together with an agent. Each document has its own conversation, and you see every change as it happens.</p>${
    documents.length
      ? `<ul class="doc-list">${documents.map((document) => documentCard(state, document, look?.(newestVersion(document).file.id), now)).join('')}</ul>`
      : empty(
          native
            ? 'No documents yet. Start a new one, open a Word file, or ask an agent to write one.'
            : 'Open the desktop app to write documents.',
        )
  }</section>`;
}

const tool = (id: Tool, label: string, content: string) =>
  `<button type="button" class="web-tool" data-tool="${id}" aria-label="${label}" title="${label}">${content}</button>`;
const act = (id: string, label: string, pictogram: IconName) =>
  `<button type="button" class="web-tool" data-document="${id}" aria-label="${label}" title="${label}">${icon(pictogram)}</button>`;

export const paragraphStyles = [
  ['Normal', 'Text'],
  ['Title', 'Title'],
  ['Heading1', 'Heading 1'],
  ['Heading2', 'Heading 2'],
  ['Heading3', 'Heading 3'],
] as const;

export const documentPane = (): string =>
  `<header><input class="doc-title" aria-label="Title of the document" maxlength="120" autocomplete="off" spellcheck="false"><span class="doc-state" role="status"></span><button type="button" class="jx-button jx-button--ghost" data-document="versions" aria-haspopup="dialog">Versions</button>${button({ label: 'Open in Word', variant: 'ghost', attrs: { 'data-document': 'outside' } })}${act('close', 'Close the document', 'close')}</header>` +
  `<div class="doc-tools" role="toolbar" aria-label="Formatting">${tool('history.undo', 'Undo', icon('undo'))}${tool('history.redo', 'Redo', icon('redo'))}<i></i>${select(
    {
      options: paragraphStyles.map(([value, label]) => ({ value, label })),
      value: 'Normal',
      attrs: { 'aria-label': 'Paragraph style', class: 'doc-style' },
    },
  )}<i></i>${tool('text.bold', 'Bold', '<b>B</b>')}${tool('text.italic', 'Italic', '<em>I</em>')}${tool('text.underline', 'Underline', '<u>U</u>')}<i></i>${tool('list.bullet', 'Bulleted list', icon('bullets'))}${tool('list.numbered', 'Numbered list', icon('numbers'))}${tool('table.insert', 'Insert a table', icon('table'))}<button type="button" class="doc-print" data-document="print" aria-pressed="false" title="Show the document in its own colours, as it prints">Print view</button></div>` +
  '<div class="doc-change" hidden><span role="status"></span><button type="button" class="jx-button jx-button--ghost" data-document="undo-agent">Undo</button><button type="button" class="jx-button" data-document="keep">Keep</button></div><div class="doc-pages" tabindex="0" role="region" aria-label="Pages"></div><p class="doc-wait" role="status">Opening…</p>';

export const saveText: Readonly<Record<OpenDocument['state'], string>> = {
  saved: 'Saved',
  changed: 'Saving…',
  saving: 'Saving…',
  failed: 'Not saved',
};

export function versionsView(state: Workspace, document: WorkDocument, now = new Date()): string {
  const rows = [...document.versions].reverse().map(({ at, by, file }, index) => {
    const first = index === document.versions.length - 1;
    const name = index === 0 ? 'The newest version' : first ? 'The first version' : when(at, now);
    const about =
      index === 0 || first ? `${authorOf(state, by)}, ${when(at, now)}` : authorOf(state, by);
    return `<li><span><strong>${e(name)}</strong><small>${e(about)}</small></span>${index ? btn('document-restore', 'Go back to this', { id: `${document.id}|${file.id}`, className: 'ghost' }) : ''}</li>`;
  });
  return `<p class="small muted">Going back adds a new version, so nothing is lost.</p><ul class="doc-versions">${rows.join('')}</ul>`;
}

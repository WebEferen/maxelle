import {
  matchesSearch,
  newestVersion,
  ofDocument,
  unreadCount,
  type WorkDocument,
  type Workspace,
} from '@maxelle/core';
import { stayItem, syncSection, syncState, type SyncShown } from './document-sync.js';
import { icon, menu, select, selectField, toggle, type IconName } from '@maxelle/design-system';
import type { Look } from '../files.js';
import { relativeTime } from '../relative-time.js';
import type { OpenDocument } from '../desk.js';
import { kindOf, kinds } from '../kinds.js';
import type { Tool } from '../writer.js';
import { action as btn, escapeText as e } from '../view-helpers.js';
import { guide, line } from './empty.js';
import { revealLabel } from './file-card.js';
import { findAgent, studioHead } from './shared.js';

const steps = [
  ['Ask or start writing', 'Tell an agent what you need, or pick a kind below.'],
  ['Write side by side', 'The page stays next to the chat, and you both change it.'],
  ['Keep or undo', 'Changes are marked, and earlier versions stay.'],
] as const;

/** A page two people work on: a request goes in, marked changes and older versions come out. */
const emptyDocuments = (after: string) =>
  guide({
    after,
    id: 'doc',
    title: 'Nothing written yet',
    steps,
    art: `<g fill="none" stroke="#6b6b6b" stroke-width="1.5" stroke-dasharray="2 6" stroke-linecap="round"><path d="M136 100h58"/><path d="M366 150h58"/></g>
  <rect x="8" y="76" width="126" height="48" rx="18" fill="#2d2d2d"/>${line(26, 92, 88, '#a6a6a6')}${line(26, 104, 58, '#6e6e6e')}
  <g transform="rotate(5 280 135)"><rect x="204" y="22" width="152" height="214" rx="12" fill="#1c1c1c" stroke="#3a3a3a"/></g>
  <rect x="200" y="22" width="160" height="222" rx="12" fill="url(#doc-paper)" stroke="#5a5a5a"/>
  ${line(220, 46, 78, '#ededed')}${line(220, 72, 118)}${line(220, 86, 104)}${line(220, 100, 112)}
  <rect x="213" y="117" width="134" height="38" rx="7" fill="#fff" fill-opacity=".13"/>${line(220, 126, 112, '#f2f2f2')}${line(220, 140, 74, '#f2f2f2')}
  ${line(220, 170, 108)}${line(220, 184, 60)}<rect x="285" y="179" width="2" height="16" rx="1" fill="#fff"/>
  <image href="./assets/maxelle-head.png" x="334" y="116" width="40" height="40"/>
  <rect x="289" y="194" width="38" height="20" rx="10" fill="#f0f0f0"/><text x="308" y="208" fill="#151515" font-size="11" font-weight="700" text-anchor="middle">You</text>
  <g fill="#262626" stroke="#4a4a4a"><rect x="460" y="92" width="72" height="96" rx="9" opacity=".45"/><rect x="446" y="101" width="72" height="96" rx="9" opacity=".75"/><rect x="432" y="110" width="72" height="96" rx="9"/></g>${line(444, 126, 32, '#d8d8d8')}${line(444, 142, 46)}${line(444, 155, 38)}${line(444, 168, 44)}`,
  });

const openFile = ['Open a file', 'One you already have on this computer'] as const;

/** One button for everything that can be made. */
const newMenu = (): string =>
  menu({
    label: 'New document',
    icon: icon('plus'),
    className: 'doc-create',
    items: [
      ...kinds.map((kind) => ({
        label: kind.name,
        description: kind.about,
        icon: icon(kind.icon),
        action: 'document-new',
        id: kind.id,
      })),
      {
        label: openFile[0],
        description: openFile[1],
        icon: icon('open'),
        action: 'document-import',
      },
    ],
  });

/** The same choices, all in sight, while there is nothing yet. */
const choices = (): string =>
  `<ul class="doc-choices" aria-label="New document">${[
    ...kinds.map(({ id, name, about, icon: pictogram }) => ({
      action: 'document-new',
      id,
      name,
      about,
      pictogram,
    })),
    {
      action: 'document-import',
      id: '',
      name: openFile[0],
      about: openFile[1],
      pictogram: 'open' as const,
    },
  ]
    .map(
      ({ action, id, name, about, pictogram }) =>
        `<li><button type="button" data-action="${action}" data-id="${id}">${icon(pictogram)}<strong>${e(name)}</strong><span>${e(about)}</span></button></li>`,
    )
    .join('')}</ul>`;

/** What search looks through. */
const wordsOf = (document: WorkDocument, look: ((id: string) => Look | undefined) | undefined) => {
  const { id, name } = newestVersion(document).file;
  return kindOf(name)?.read(look?.(id)?.text ?? '') ?? '';
};

const when = (at: string, now: Date) => {
  const text = relativeTime(at, now);
  return text === 'now' ? 'Just now' : text;
};
const authorOf = (state: Workspace, by: string) =>
  by ? (findAgent(state, by)?.name ?? 'An agent') : 'You';

const changedAt = (document: WorkDocument) => Date.parse(newestVersion(document).at);

/** A few words for who may read it. Nothing for the usual case, its own conversation only. */
export function readersLabel(state: Workspace, { access }: WorkDocument): string {
  if (!access) return '';
  if (access === 'all') return 'All agents';
  const names = access.flatMap((id) => findAgent(state, id)?.name ?? []);
  return names.length > 1 ? `${names.length} agents` : (names[0] ?? 'No agents chosen');
}

export function accessView(state: Workspace, document: WorkDocument): string {
  const { id, access } = document;
  const mode = !access ? 'own' : access === 'all' ? 'all' : 'chosen';
  const agents = state.agents
    .map((agent) =>
      toggle({
        name: 'reader',
        label: agent.name,
        checked: Array.isArray(access) && access.includes(agent.id),
        attrs: { 'data-access': id, value: agent.id },
      }),
    )
    .join('');
  return (
    '<div class="doc-access">' +
    selectField('Who may read it', {
      options: [
        { value: 'own', label: 'Only its own conversation' },
        { value: 'chosen', label: 'Chosen agents' },
        { value: 'all', label: 'All agents' },
      ],
      value: mode,
      attrs: { 'data-access': id, class: 'doc-access-mode' },
    }) +
    `<fieldset class="doc-readers"${mode === 'chosen' ? '' : ' hidden'}><legend class="sr-only">Agents</legend>${agents}</fieldset>` +
    '<p class="small muted">An agent on a cloud model sends what it reads to that provider.</p></div>'
  );
}

function documentCard(
  state: Workspace,
  document: WorkDocument,
  look: Look | undefined,
  now: Date,
  sync: SyncShown,
): string {
  const { id, title } = document;
  const { at, by } = newestVersion(document);
  const kind = kindOf(newestVersion(document).file.name) ?? kinds[0]!;
  const readers = readersLabel(state, document);
  const about =
    (look?.missing ? 'On another computer' : `${authorOf(state, by)}, ${relativeTime(at, now)}`) +
    (readers ? ` · ${readers}` : '');
  const kept = syncState(state, document, sync);
  const page = kind.preview(look?.text ?? '');
  const room = state.rooms.find((entry) => entry.id === document.roomId);
  const unread =
    room && !room.muted && unreadCount(room) && ofDocument(state, room.id)
      ? '<span class="doc-unread"><span class="sr-only">Unread replies</span></span>'
      : '';
  const plain = kind.id === 'document';
  const badge = plain
    ? ''
    : `<span class="doc-kind" data-kind="${kind.id}" aria-hidden="true">${icon(kind.icon)}</span>`;
  const named = plain ? '' : `<span class="sr-only">${kind.name} </span>`;
  return `<li class="doc-card" data-key="doc:${e(id)}">${page}${badge}${unread}<button type="button" class="doc-open" data-action="document-open" data-id="${e(id)}">${named}<strong>${e(title)}</strong><span>${e(about)}</span>${kept ? `<span class="doc-kept">${e(kept)}</span>` : ''}</button>${menu(
    {
      label: '',
      icon: icon('more'),
      className: 'doc-menu',
      attrs: { id: 'doc-menu-' + id, 'aria-label': 'Options for ' + title },
      items: [
        { label: 'Access', action: 'document-access', id },
        ...(kind.hides ? [{ label: 'Hide personal data', action: 'document-hide', id }] : []),
        ...stayItem(state, document, sync),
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
  { query = '', used = false, sync }: { query?: string; used?: boolean; sync: SyncShown },
  now = new Date(),
): string {
  const all = [...(state.documents ?? [])].sort((a, b) => changedAt(b) - changedAt(a));
  const documents = all.filter(
    (document) =>
      (!used || !!document.access) &&
      (!query.trim() || matchesSearch(document.title + ' ' + wordsOf(document, look), query)),
  );
  return `<section class="page studio-page doc-page">${studioHead(
    'Documents',
    native ? newMenu() : '',
  )}<p class="page-lead">Write together with an agent. Each document has its own conversation, and you see every change as it happens.</p>${native ? syncSection(state, sync, now) : ''}${
    all.length
      ? `<div class="doc-filter"><input type="text" id="document-search" class="log-search" role="searchbox" aria-label="Search documents" placeholder="Search documents" autocomplete="off" value="${e(query)}">${toggle({ label: 'Used by agents', checked: used, attrs: { id: 'document-used' } })}</div>`
      : ''
  }${
    all.length && !documents.length
      ? '<p class="empty">No documents match.</p>'
      : documents.length
        ? `<ul class="doc-list">${documents.map((document) => documentCard(state, document, look?.(newestVersion(document).file.id), now, sync)).join('')}</ul>`
        : native
          ? emptyDocuments(choices())
          : '<p class="empty">Open the desktop app to write documents.</p>'
  }${trash(state, now)}</section>`;
}

function trash(state: Workspace, now: Date): string {
  const entries = [...(state.deletedDocuments ?? [])].sort((a, b) =>
    b.until.localeCompare(a.until),
  );
  if (!entries.length) return '';
  const rows = entries.map(({ document: { id, title }, until }) => {
    const days = Math.max(1, Math.ceil((Date.parse(until) - now.getTime()) / 86_400_000));
    return `<li data-key="trash:${e(id)}"><span><strong>${e(title)}</strong><small>Goes for good in ${days} ${days === 1 ? 'day' : 'days'}</small></span><div>${btn('document-recover', 'Restore', { id, className: '', variant: 'ghost' })}${btn('document-purge', 'Delete for good', { id, className: '', variant: 'ghost' })}</div></li>`;
  });
  return `<section class="doc-trash" aria-labelledby="doc-trash-title"><h2 id="doc-trash-title">Recently deleted</h2><ul class="doc-versions">${rows.join('')}</ul></section>`;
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

const headerButton = (action: string, label: string, more = '', dialog = true) =>
  `<button type="button" class="jx-button jx-button--ghost doc-secondary${more}" data-document="${action}"${dialog ? ' aria-haspopup="dialog"' : ''}>${label}</button>`;

/** The Export menu, and the menu that holds the rest where there is no room for it. */
export const paneMenus = (
  exports: readonly { id: string; label: string }[],
  more: readonly { id: string; label: string }[],
): string =>
  menu({
    label: 'Export',
    className: 'doc-export',
    items: exports.map(({ id, label }) => ({ label, action: 'document-export', id })),
  }) +
  menu({
    label: '',
    icon: icon('more'),
    className: 'doc-more',
    attrs: { 'aria-label': 'More' },
    items: more.map(({ id, label }) => ({ label, action: 'document-pane', id })),
  });

export const documentPane = (): string =>
  `<header><input class="doc-title" aria-label="Title of the document" maxlength="120" autocomplete="off" spellcheck="false"><span class="doc-state" role="status"></span>${headerButton('access', 'Access')}${headerButton('hide', 'Hide personal data')}${headerButton('versions', 'Versions')}${headerButton('outside', 'Open in Word', '', false)}${headerButton('print', 'Print view', ' doc-scene-print', false)}<span class="doc-menus"></span>${act('close', 'Close the document', 'close')}</header>` +
  `<div class="doc-tools" role="toolbar" aria-label="Formatting">${tool('history.undo', 'Undo', icon('undo'))}${tool('history.redo', 'Redo', icon('redo'))}<i></i>${select(
    {
      options: paragraphStyles.map(([value, label]) => ({ value, label })),
      value: 'Normal',
      attrs: { 'aria-label': 'Paragraph style', class: 'doc-style' },
    },
  )}<i></i>${tool('text.bold', 'Bold', '<b>B</b>')}${tool('text.italic', 'Italic', '<em>I</em>')}${tool('text.underline', 'Underline', '<u>U</u>')}<i></i>${tool('list.bullet', 'Bulleted list', icon('bullets'))}${tool('list.numbered', 'Numbered list', icon('numbers'))}${tool('table.insert', 'Insert a table', icon('table'))}<button type="button" class="doc-print" data-document="print" aria-pressed="false" title="Show the document in its own colours, as it prints">Print view</button></div>` +
  '<div class="doc-change" hidden><span role="status"></span><button type="button" class="jx-button jx-button--ghost" data-document="undo-agent">Undo</button><button type="button" class="jx-button" data-document="keep">Keep</button></div><div class="doc-hidden" hidden><span role="status"></span>' +
  toggle({ label: 'Show real data', attrs: { class: 'doc-real-switch' } }) +
  '<button type="button" class="jx-button jx-button--ghost" data-document="save-real">Save with real data</button></div><div class="doc-pages" tabindex="0" role="region" aria-label="Pages"></div><div class="doc-real" tabindex="0" role="region" aria-label="Text with the real data" hidden></div><p class="doc-wait" role="status">Opening…</p>';

export const saveText: Readonly<Record<OpenDocument['state'], string>> = {
  saved: 'Saved',
  changed: 'Saving…',
  saving: 'Saving…',
  failed: 'Not saved',
};

export function versionsView(state: Workspace, document: WorkDocument, now = new Date()): string {
  // Slides and frames can be looked at before anybody goes back to them.
  const looks = !!kindOf(newestVersion(document).file.name)?.growing;
  const rows = [...document.versions].reverse().map(({ at, by, file }, index) => {
    const first = index === document.versions.length - 1;
    const name = index === 0 ? 'The newest version' : first ? 'The first version' : when(at, now);
    const about =
      index === 0 || first ? `${authorOf(state, by)}, ${when(at, now)}` : authorOf(state, by);
    return `<li><span><strong>${e(name)}</strong><small>${e(about)}</small></span>${index ? `<div>${looks ? btn('document-look', 'Look', { id: `${document.id}|${file.id}`, className: '', variant: 'ghost' }) : ''}${btn('document-restore', 'Go back to this', { id: `${document.id}|${file.id}`, className: '', variant: 'ghost' })}</div>` : ''}</li>`;
  });
  return `<p class="small muted">Going back adds a new version, so nothing is lost.</p><ul class="doc-versions">${rows.join('')}</ul>`;
}

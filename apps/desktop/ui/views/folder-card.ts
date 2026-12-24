import type { FolderAsk as Asked, Message } from '@maxelle/core';
import type {
  FolderChange,
  FolderDiff,
  FolderProcess,
  FolderView,
} from '@maxelle/desktop-platform';
import { button, icon, menu } from '@maxelle/design-system';
import type { LiveFolder } from '../folders.js';
import { action as btn, escapeText as e } from '../view-helpers.js';

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Above the field of the composer. */
export function folderBadge(view: FolderView | undefined): string {
  const folder = view?.folder;
  if (!folder) return '';
  return `<div class="folder-badge">${icon('folder')}<span title="${e(folder.path)}">${e(folder.name)}</span>${button(
    {
      variant: 'icon',
      icon: icon('close'),
      attrs: {
        'data-action': 'folder-remove',
        'data-id': '',
        'aria-label': 'Stop working in ' + folder.name,
        title: 'Stop working in this folder',
      },
    },
  )}</div>`;
}

/** In the head of the chat. */
export function folderMenu(view: FolderView | undefined, roomId: string): string {
  const folder = view?.folder;
  if (!folder) return '';
  return menu({
    label: folder.name,
    icon: icon('folder'),
    className: 'folder-head',
    attrs: {
      id: 'folder-menu-' + roomId,
      'aria-label': 'Folder ' + folder.name,
      title: folder.path,
    },
    items: [
      {
        label: folder.auto ? 'Ask before applying changes' : 'Apply changes by itself',
        action: 'folder-auto',
        id: folder.auto ? 'off' : 'on',
      },
      { label: 'Choose another folder', action: 'folder-pick', id: '' },
      { label: 'Stop working in this folder', action: 'folder-remove', id: '' },
      { label: 'No web search or services here', action: 'folder-note', id: '', disabled: true },
    ],
  });
}

/** An agent asks for a folder. Only the person picks one. */
export function folderAskCard(message: Message, agent: string, has: boolean): string {
  const asked: Asked | undefined = message.folder;
  if (!asked || asked.state === 'declined') return '';
  if (asked.state === 'picked' || has) return '';
  return `<section class="plan-card" data-state="proposed" aria-label="Folder to work in">
    <p class="recall-ask"><strong>${e(agent)} asks for a folder</strong><small>${e(asked.why)} Only the folder you pick can be read, and its files change only when you apply.</small></p>
    <div class="plan-foot">${btn('folder-decline', 'Not now', { id: message.id })}${btn('folder-choose', 'Choose folder', { id: message.id, className: 'primary' })}</div></section>`;
}

export function folderConsentCard(folder: string, provider: string): string {
  return `<section class="plan-card" data-state="proposed" aria-label="Permission to send the folder">
    <p class="recall-ask"><strong>Send parts of ${e(folder)} to ${e(provider)}?</strong>
    <small>The agent reads files there to work. Files with secrets and ignored files are never read.</small>
    <small>With a folder, this chat has no web search and no connected services.</small></p>
    <div class="plan-foot">${btn('folder-deny', 'Answer without', { id: '' })}${btn('folder-allow', 'Allow', { id: '', className: 'primary' })}</div></section>`;
}

const shownSteps = 4;
/** What the reply is doing in the folder now, and the question before a command. */
export function folderLive(agent: string, live: LiveFolder, sandboxed: boolean): string {
  const { ask, steps } = live;
  const recent = steps.slice(-shownSteps);
  const list = recent
    .map(
      (text, index) =>
        `<li${index === recent.length - 1 ? ' data-now' : ''}><i aria-hidden="true"></i><span>${e(text)}</span></li>`,
    )
    .join('');
  return (
    `<section class="control-live" data-key="folder-live" aria-label="Work in the folder"${ask ? ' data-asks' : ''}>` +
    `<div class="control-head"><span class="control-mark">${icon('folder')}</span><strong>${ask ? 'May I?' : e(agent) + ' is working'}</strong>` +
    btn('folder-stop', 'Stop', { id: '' }) +
    '</div>' +
    (ask
      ? `<div role="alert"><p class="control-ask">${e(ask.text)}</p>${ask.command ? `<code class="folder-command" tabindex="0">${e(ask.command)}</code>` : ''}</div><div class="control-answers">${btn('folder-answer', ask.command ? 'Don’t' : 'Stop here', { id: 'no' })}${ask.remember ? btn('folder-answer', 'Allow in this chat', { id: 'chat' }) : ''}${btn('folder-answer', ask.command ? 'Run once' : 'Go on', { id: 'once', className: 'primary' })}</div>`
      : `<ol>${list || '<li data-now><i aria-hidden="true"></i><span>Thinking</span></li>'}</ol>` +
        (sandboxed
          ? ''
          : '<p class="folder-note">Commands have no sandbox on this computer.</p>')) +
    '</section>'
  );
}

function diffView(path: string, diff: FolderDiff | null): string {
  if (!diff) return '<p class="folder-note">Reading…</p>';
  if (diff.binary) return '<p class="folder-note">Not a text file.</p>';
  const marks = { added: '+', removed: '−', same: ' ', gap: '' };
  return (
    `<pre class="folder-diff" tabindex="0" aria-label="${e('Changes in ' + path)}">` +
    diff.lines
      .map(({ kind, text }) =>
        kind === 'gap'
          ? '<span data-kind="gap">⋯</span>'
          : `<span data-kind="${kind}">${marks[kind]} ${e(text)}</span>`,
      )
      .join('') +
    (diff.truncated ? '<span data-kind="gap">The rest is not shown</span>' : '') +
    '</pre>'
  );
}

const states = { added: 'New', modified: 'Changed', deleted: 'Deleted' };

function changeRow(change: FolderChange, diffs: ReadonlyMap<string, FolderDiff | null>): string {
  const { path, kind, state, added, removed, canUndo } = change;
  const open = diffs.has(path);
  const actions =
    state === 'accepted'
      ? '<span class="folder-state">Applied</span>' +
        (canUndo ? btn('folder-undo', 'Undo', { id: path, aria: 'Undo ' + path }) : '')
      : btn('folder-discard', 'Discard', { id: path, aria: 'Discard ' + path }) +
        (state === 'conflict'
          ? '<span class="folder-state">You changed it too</span>'
          : btn('folder-accept', 'Apply', { id: path, aria: 'Apply ' + path }));
  return (
    `<li data-key="${e('change:' + path)}"><div class="folder-row">` +
    `<button type="button" class="folder-file" data-action="folder-diff" data-id="${e(path)}" aria-expanded="${open}">${icon('right')}<span>${e(path)}</span><small>${states[kind]}${added || removed ? ` +${added} −${removed}` : ''}</small></button>` +
    `<span class="folder-actions">${actions}</span></div>` +
    (open ? diffView(path, diffs.get(path)!) : '') +
    '</li>'
  );
}

/** One card for what waits in the copy of this chat. */
export function folderChanges(
  view: FolderView | undefined,
  diffs: ReadonlyMap<string, FolderDiff | null>,
  open: boolean,
): string {
  const changes = view?.changes ?? [];
  if (!view?.folder || !changes.length) return '';
  const waiting = changes.filter(({ state }) => state !== 'accepted');
  const title = waiting.length
    ? count(waiting.length, 'file') + ' changed'
    : count(changes.length, 'change') + ' applied';
  return (
    `<section class="plan-card folder-card" data-key="folder-card" aria-label="${title}">` +
    `<button type="button" class="folder-head-row" data-action="folder-list" data-id="" aria-expanded="${open}">${icon('folder')}<span>${title}</span>${icon('right')}</button>` +
    (open ? `<ul>${changes.map((change) => changeRow(change, diffs)).join('')}</ul>` : '') +
    (waiting.length
      ? '<div class="plan-foot">' +
        btn('folder-discard', 'Discard all', { id: '' }) +
        (waiting.some(({ state }) => state === 'pending')
          ? btn('folder-accept', 'Apply all', { id: '', className: 'primary' })
          : '') +
        '</div>'
      : '') +
    '</section>'
  );
}

const address = (url: string | undefined) =>
  url ? `<a class="md-link" href="${e(url)}">${e(url)}</a>` : '';
export function ranFor(startedAt: string): string {
  const minutes = Math.floor((Date.now() - Date.parse(startedAt)) / 60_000);
  if (minutes < 1) return 'under a minute';
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}
const lastLines = (output: string) => output.trimEnd().split('\n').slice(-8).join('\n');

/** One line in the chat for each program it left running. */
export function folderRunning(processes: readonly FolderProcess[], roomId: string): string {
  return processes
    .filter(({ room }) => room === roomId)
    .map(
      ({ id, name, url }) =>
        `<p class="folder-running" data-key="${e('process:' + id)}"><i aria-hidden="true"></i><span>${e(name)} is running</span>${address(url)}${btn('running-stop', 'Stop', { id, aria: 'Stop ' + name })}</p>`,
    )
    .join('');
}

/** At the bottom of the sidebar, only while something runs. */
export function runningButton(count: number): string {
  if (!count) return '';
  const label = `${count} running in the background`;
  return `<button type="button" class="dock-link dock-running" data-action="running-open" aria-label="${label}">
      <span class="dock-glyph"><b>${count}</b></span><span class="dock-label" aria-hidden="true">Running</span>
      <span class="dock-tip" aria-hidden="true">${label}</span></button>`;
}

export function runningPanel(
  processes: readonly FolderProcess[],
  titleOf: (roomId: string) => string,
): string {
  if (!processes.length) return '<p>Nothing is running.</p>';
  return (
    '<ul class="running-list">' +
    processes
      .map(
        ({ id, room, name, url, startedAt, output }) =>
          `<li data-id="${e(id)}"><div class="folder-row"><span><strong>${e(name)}</strong><small>${e(titleOf(room))} · <span data-for="time">${ranFor(startedAt)}</span></small></span>${btn('running-stop', 'Stop', { id, aria: 'Stop ' + name })}</div>` +
          address(url) +
          `<pre class="folder-diff" tabindex="0" aria-label="${e('Last output of ' + name)}">${e(lastLines(output))}</pre></li>`,
      )
      .join('') +
    '</ul><div class="actions">' +
    btn('running-stop', 'Stop all', { id: '', className: 'primary' }) +
    '</div>'
  );
}

/** Brings an open panel up to date without moving the focus. False when it has to be drawn anew. */
export function updateRunning(panel: Element, processes: readonly FolderProcess[]): boolean {
  const rows = [...panel.querySelectorAll<HTMLElement>('.running-list > li')];
  if (rows.length !== processes.length) return false;
  return processes.every(({ id, url, startedAt, output }, index) => {
    const row = rows[index];
    if (row.dataset.id !== id || !!row.querySelector('.md-link') !== !!url) return false;
    row.querySelector('[data-for="time"]')!.textContent = ranFor(startedAt);
    row.querySelector('pre')!.textContent = lastLines(output);
    return true;
  });
}

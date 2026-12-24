import { button, icon } from '@maxelle/design-system';
import type {
  CodeChange,
  CodeChat,
  CodeDiff,
  CodeProcess,
} from '../../../../packages/code/types.js';
import { action as btn, escapeText as e } from '../view-helpers.js';

export type PaneTab = 'changes' | 'preview' | 'files' | 'processes';
export type PreviewWidth = 'full' | 'phone' | 'tablet';

export interface PaneView {
  tab: PaneTab;
  /** The change whose lines are shown. */
  diffOf: string;
  diff: CodeDiff | undefined;
  files: { files: string[]; more?: boolean } | undefined;
  folders: ReadonlySet<string>;
  file: { path: string; text: string; binary: boolean } | undefined;
  address: string;
  width: PreviewWidth;
  /** A page can be shown inside the app. */
  native: boolean;
  /** An address was printed that the person has not looked at. */
  news: boolean;
}

const tabs: [PaneTab, string][] = [
  ['changes', 'Changes'],
  ['preview', 'Preview'],
  ['files', 'Files'],
  ['processes', 'Processes'],
];

export const pendingOf = (chat: CodeChat) =>
  chat.changes.filter((change) => change.state !== 'accepted');

export function pane(chat: CodeChat, view: PaneView): string {
  const counts: Partial<Record<PaneTab, number>> = {
    changes: pendingOf(chat).length,
    processes: chat.processes.filter((process) => process.state === 'running').length,
  };
  const bar = tabs
    .map(
      ([id, name]) =>
        `<button type="button" role="tab" id="code-tab-${id}" class="code-tab" aria-selected="${view.tab === id}" data-action="code-tab" data-id="${id}">${name}${counts[id] ? ` <span class="code-tab-count">${counts[id]}</span>` : ''}${id === 'preview' && view.news ? '<i class="code-news" aria-hidden="true"></i><span class="sr-only">, a new address</span>' : ''}</button>`,
    )
    .join('');
  const body = {
    changes: () => changes(chat, view),
    preview: () => preview(chat, view),
    files: () => files(view),
    processes: () => processes(chat.processes),
  }[view.tab]();
  return `<header class="code-pane-head">${button({
    variant: 'icon',
    icon: icon('left'),
    className: 'code-pane-back',
    attrs: { 'data-action': 'code-pane', 'data-id': 'close', 'aria-label': 'Back to the chat' },
  })}<div role="tablist" aria-label="Side pane">${bar}</div>${button({
    variant: 'icon',
    icon: icon('close'),
    className: 'code-pane-close',
    attrs: {
      'data-action': 'code-pane',
      'data-id': 'close',
      'aria-label': 'Close the side pane',
      title: 'Close',
    },
  })}</header><div class="code-pane-body" role="tabpanel" aria-labelledby="code-tab-${view.tab}" data-tab="${view.tab}">${body}</div>`;
}

const kinds: Record<CodeChange['kind'], string> = {
  added: 'New',
  modified: 'Changed',
  deleted: 'Deleted',
};

function diffLines(diff: CodeDiff | undefined, path: string): string {
  if (diff?.path !== path) return '<p class="code-none" role="status">Loading…</p>';
  if (diff.binary) return '<p class="code-none">Not a text file.</p>';
  const mark = { added: '+', removed: '-', same: ' ', gap: '' };
  return `<pre class="code-diff" tabindex="0" aria-label="Changes in ${e(path)}">${diff.lines
    .map((line) =>
      line.kind === 'gap'
        ? '<span class="gap">⋯</span>'
        : `<span class="${line.kind}"><i>${mark[line.kind]}</i>${e(line.text)}</span>`,
    )
    .join('')}${diff.truncated ? '<span class="gap">The rest is not shown.</span>' : ''}</pre>`;
}

function changes(chat: CodeChat, view: PaneView): string {
  const busy = ['running', 'waiting', 'queued'].includes(chat.state);
  const pending = pendingOf(chat);
  if (!chat.changes.length)
    return '<p class="code-none">Nothing changed yet. Your own files are as you left them.</p>';
  const one = (change: CodeChange) => {
    const { path, state } = change;
    const open = path === view.diffOf;
    const act = (action: string, label: string, variant: 'primary' | 'ghost' | 'secondary') =>
      button({
        label,
        variant,
        attrs: { 'data-action': action, 'data-id': path, 'aria-label': `${label} ${path}` },
      });
    const counted =
      state === 'accepted'
        ? 'Accepted'
        : change.binary
          ? kinds[change.kind]
          : `${kinds[change.kind]} +${change.added} -${change.removed}`;
    return `<li data-state="${state}"><button type="button" class="code-change" data-action="code-diff" data-id="${e(path)}" aria-expanded="${open}">${icon('right')}<span class="code-name" title="${e(path)}"><bdi>${e(path)}</bdi></span><span class="code-count">${counted}</span></button>${
      open
        ? `${state === 'conflict' ? '<p class="code-conflict">You changed this file since the copy was made, so accepting leaves yours as it is.</p>' : ''}${diffLines(view.diff, path)}<div class="code-change-actions">${
            change.kind === 'deleted' ? '' : act('code-whole', 'Whole file', 'ghost')
          }${change.canUndo && !busy ? act('code-undo', 'Undo', 'secondary') : ''}${
            state === 'accepted' || busy
              ? ''
              : act('code-discard', 'Discard', 'ghost') +
                (state === 'conflict' ? '' : act('code-accept', 'Accept', 'primary'))
          }</div>`
        : ''
    }</li>`;
  };
  const head = pending.length
    ? `<div class="code-pane-bar"><span>${pending.length} waiting for you</span>${
        busy
          ? ''
          : btn('code-discard-all', 'Discard all', { variant: 'ghost' }) +
            btn('code-accept', 'Accept all', { variant: 'primary' })
      }</div>`
    : '<div class="code-pane-bar"><span>Nothing waits for you.</span></div>';
  return `${head}<ul class="code-changes" data-scroll="changes">${chat.changes.map(one).join('')}</ul>`;
}

const widths: [PreviewWidth, string][] = [
  ['full', 'Full'],
  ['tablet', '768'],
  ['phone', '390'],
];

function preview(chat: CodeChat, view: PaneView): string {
  const addresses = chat.processes.filter((process) => process.url && process.state === 'running');
  const tool = (action: string, label: string, pictogram: 'reload' | 'open', off: boolean) =>
    button({
      variant: 'icon',
      icon: icon(pictogram),
      disabled: off,
      attrs: { 'data-action': action, 'data-id': '', 'aria-label': label, title: label },
    });
  const sizes = widths
    .map(
      ([id, label]) =>
        `<button type="button" class="code-width" data-action="code-width" data-id="${id}" aria-pressed="${view.width === id}">${label}</button>`,
    )
    .join('');
  const found =
    addresses.length > 1 || (addresses.length && addresses[0].url !== view.address)
      ? `<div class="code-addresses">${addresses
          .map((process) =>
            btn('code-preview', `${process.name}: ${process.url}`, { id: process.url! }),
          )
          .join('')}</div>`
      : '';
  if (chat.where === 'cloud')
    return '<p class="code-none">A page that runs in your cloud computer cannot be previewed yet. The live view there does not open addresses of the computer itself. Its output is under Processes.</p>';
  const empty = view.address
    ? view.native
      ? ''
      : '<p>The page is shown inside the desktop app. Here, open it in your browser.</p>'
    : '<p>Nothing to preview yet. Run the project from Overview, or ask the agent to start it, and its address appears here.</p>';
  return `<div class="code-preview-bar">${tool('code-reload', 'Reload', 'reload', !view.address)}<form id="code-preview-form"><input class="jx-input" name="address" aria-label="Address on this computer" placeholder="localhost:3000" autocomplete="off" spellcheck="false" maxlength="200" value="${e(view.address)}"></form>${tool('code-outside', 'Open in your browser', 'open', !view.address)}</div>
    <div class="code-widths" role="group" aria-label="Width of the page">${sizes}</div>${found}
    <div class="code-stage"><div class="code-slot" data-width="${view.width}">${empty}</div></div>`;
}

export const wholeFile = (file: { text: string; binary: boolean }): string =>
  file.binary
    ? '<p>Not a text file.</p>'
    : `<pre class="code-whole" tabindex="0" aria-label="The file in the copy">${e(file.text)}</pre>`;

interface Row {
  path: string;
  name: string;
  depth: number;
  folder: boolean;
}

/** What is visible of the tree: the folders that are open, and what lies in them. */
export function treeRows(files: readonly string[], open: ReadonlySet<string>): Row[] {
  const rows: Row[] = [];
  const seen = new Set<string>();
  // Folders before files, at every level.
  const key = (path: string) =>
    path
      .split('/')
      .map((part, at, all) => (at < all.length - 1 ? '0' : '1') + part)
      .join('/');
  for (const [, file] of files.map((file) => [key(file), file] as const).sort()) {
    const parts = file.split('/');
    for (let depth = 0; depth < parts.length; depth++) {
      const path = parts.slice(0, depth + 1).join('/');
      const folder = depth < parts.length - 1;
      if (!seen.has(path)) {
        seen.add(path);
        rows.push({ path, name: parts[depth], depth, folder });
      }
      if (folder && !open.has(path)) break;
    }
  }
  return rows;
}

function files(view: PaneView): string {
  if (view.file)
    return `<div class="code-pane-bar">${btn('code-file-close', 'Files', { variant: 'ghost', pictogram: 'left' })}<span class="code-name" title="${e(view.file.path)}"><bdi>${e(view.file.path)}</bdi></span></div>${
      view.file.binary
        ? '<p class="code-none">Not a text file.</p>'
        : `<pre class="code-whole" tabindex="0" data-scroll="file" aria-label="${e(view.file.path)} in the copy">${e(view.file.text)}</pre>`
    }`;
  if (!view.files) return '<p class="code-none" role="status">Loading…</p>';
  if (!view.files.files.length)
    return '<p class="code-none">The copy is made with the first message.</p>';
  return `<ul class="code-tree" data-scroll="tree">${treeRows(view.files.files, view.folders)
    .map(
      (row) =>
        `<li><button type="button" data-action="${row.folder ? 'code-folder' : 'code-open'}" data-id="${e(row.path)}" data-depth="${Math.min(row.depth, 8)}"${row.folder ? ` aria-expanded="${view.folders.has(row.path)}"` : ''}>${row.folder ? icon('right') : '<i></i>'}<span>${e(row.name)}</span></button></li>`,
    )
    .join('')}${view.files.more ? '<li class="code-none">The list is cut here.</li>' : ''}</ul>`;
}

function processes(list: readonly CodeProcess[]): string {
  if (!list.length)
    return '<p class="code-none">Nothing runs. A development server the agent starts, or a script you run, shows here.</p>';
  return `<ul class="code-processes" data-scroll="processes">${list
    .map((process) => {
      const running = process.state === 'running';
      const act = (action: string, label: string, id = process.id) =>
        button({
          label,
          variant: 'ghost',
          attrs: {
            'data-action': action,
            'data-id': id,
            'aria-label': `${label} ${process.name}`,
          },
        });
      return `<li><header><strong>${e(process.name)}</strong><span class="code-count">${
        running ? 'Running' : process.stopped ? 'Stopped' : `Ended with code ${process.code ?? 1}`
      }</span></header><code>${e(process.command)}</code>${process.elsewhere && running ? '<p class="code-none">It serves a page inside your cloud computer, which Maxelle cannot show yet.</p>' : ''}<pre tabindex="0" data-scroll="p:${e(process.id)}" data-end aria-label="Output of ${e(process.name)}">${e(process.output) || 'No output yet.'}</pre><div class="code-change-actions">${
        process.url && running ? act('code-preview', 'Preview', process.url) : ''
      }${running ? act('code-process-stop', 'Stop') : ''}${act('code-process-again', 'Start again')}</div></li>`;
    })
    .join('')}</ul>`;
}

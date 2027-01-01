import { field, icon, input } from '@maxelle/design-system';
import type { FolderDiff } from '@maxelle/desktop-platform';
import type { SessionWork, WorkFile } from '../../../../packages/code/github-types.js';
import { action as btn, escapeText as e } from '../view-helpers.js';
import { diffView } from './folder-card.js';

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const kinds = { added: 'New', modified: 'Changed', deleted: 'Deleted' };
const pulls = { open: 'open', draft: 'a draft', merged: 'merged', closed: 'closed' };

function fileRow(file: WorkFile, diffs: ReadonlyMap<string, FolderDiff | null>): string {
  const { path, kind, added, removed, secret, workflow } = file;
  const open = diffs.has(path);
  const warning = secret ? 'May hold a secret' : workflow ? 'Changes GitHub Actions' : '';
  return (
    `<li data-key="${e('work:' + path)}"><div class="folder-row">` +
    `<button type="button" class="folder-file" data-action="code-work-diff" data-id="${e(path)}" aria-expanded="${open}">${icon('right')}<span>${e(path)}</span><small>${kinds[kind]}${added || removed ? ` +${added} −${removed}` : ''}</small></button>` +
    `${warning ? `<span class="work-warning">${warning}</span>` : ''}</div>` +
    (open ? diffView(path, diffs.get(path)!) : '') +
    '</li>'
  );
}

/** What a conversation of a project made in its copy, and the way to GitHub. */
export function workCard(
  work: SessionWork | undefined,
  diffs: ReadonlyMap<string, FolderDiff | null>,
  open: boolean,
): string {
  if (!work || (!work.files.length && !work.pull)) return '';
  const { files, pull, unsent } = work;
  const title = count(files.length, 'file') + ' changed';
  const over = pull?.state === 'merged' || pull?.state === 'closed';
  const said = !pull
    ? work.branch
      ? `On the branch ${work.branch}, without a pull request yet`
      : 'Only on this computer'
    : `#${pull.number} is ${pulls[pull.state]}${over ? '' : unsent ? ', with changes not sent yet' : ''}`;
  return (
    `<section class="plan-card folder-card work-card" data-key="work-card" aria-label="Work of this conversation">` +
    `<button type="button" class="folder-head-row" data-action="code-work-list" data-id="" aria-expanded="${open}">${icon('code')}<span>${title}</span>${icon('right')}</button>` +
    (open ? `<ul>${files.map((file) => fileRow(file, diffs)).join('')}</ul>` : '') +
    `<div class="plan-foot"><span>${e(said)}</span><span class="work-actions">` +
    (pull?.url
      ? btn('code-work-pull', 'See on GitHub', { aria: `See #${pull.number} on GitHub` })
      : '') +
    (unsent && !over
      ? btn('code-work-send', pull ? 'Send changes' : 'Open pull request', {
          className: 'primary',
        })
      : '') +
    '</span></div></section>'
  );
}

/** Shown while the copy of a conversation is made, and when that failed. */
export const copyNote = (preparing: boolean, failed: string): string =>
  preparing
    ? '<p class="code-working" role="status"><i aria-hidden="true"></i>Getting a fresh copy of the project. You can write already.</p>'
    : failed
      ? `<div class="code-problem" role="alert"><span>${e(failed)}</span>${btn('code-work-again', 'Try again')}</div>`
      : '';

export function sendForm(work: SessionWork, roomId: string, repo: string, title: string): string {
  const { files, proposal, pull } = work;
  const risky = files.filter(({ secret, workflow }) => secret || workflow);
  const check = (name: string, text: string, required = false) =>
    `<label class="work-check"><input type="checkbox" name="${name}"${required ? ' required' : ''}><span>${text}</span></label>`;
  return (
    `<form id="project-pull" class="stack" data-id="${e(roomId)}" data-stamp="${e(work.stamp)}">` +
    `<p class="small muted">${count(files.length, 'file')} ${pull ? `to #${pull.number}` : `into ${e(work.base)}`} of ${e(repo)}. Everyone who can see the repository will see this.</p>` +
    field(
      pull ? 'What changed' : 'Title',
      input({
        name: 'title',
        value: pull ? '' : proposal.title || title,
        attrs: { required: true, maxlength: 200, autocomplete: 'off' },
      }),
    ) +
    (pull
      ? ''
      : field(
          'Description',
          `<textarea name="body" rows="8" maxlength="20000">${e(proposal.body)}</textarea>`,
        ) + check('draft', 'Open it as a draft')) +
    (risky.length
      ? `<div class="work-risk"><p><strong>Look at these first</strong></p><ul>${risky.map(({ path, secret }) => `<li>${e(path)}: ${secret ? 'may hold a key or a password' : 'changes what GitHub Actions runs'}</li>`).join('')}</ul>${check('risks', 'I looked at them, send them', true)}</div>`
      : '') +
    '<p class="code-problem" role="alert"></p>' +
    `<div class="actions"><button type="submit" class="jx-button jx-button--primary">${pull ? 'Send changes' : 'Open pull request'}</button></div></form>`
  );
}

import { field, icon, input } from '@maxelle/design-system';
import type { FolderDiff } from '@maxelle/desktop-platform';
import type { SessionWork, WorkFile, WorkReview } from '../../../../packages/code/github-types.js';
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

const where = ({ path, line }: { path: string; line: number }) => path + (line ? `:${line}` : '');

/** The message that asks for what the second look found. */
export const fixWords = (review: WorkReview | undefined): string =>
  review?.findings.length
    ? `Look at these remarks and fix those that are right:\n${review.findings.map((one) => `- ${where(one)}: ${one.text}`).join('\n')}`
    : '';

function look(review: WorkReview | undefined, reading: string): string {
  if (reading)
    return `<p class="work-look" role="status">${e(reading)} is reading the changes…</p>`;
  if (!review)
    return `<div class="work-look"><span>Nobody else has read this yet</span>${btn('code-work-review', 'Get a second look')}</div>`;
  const { by, findings, unread } = review;
  const left = unread ? ` ${count(unread, 'file')} could not be shown.` : '';
  return (
    `<div class="work-look"><span>${e(by)} ${findings.length ? `has ${count(findings.length, 'remark')}` : 'found nothing wrong'}.${left}</span>` +
    `${findings.length ? btn('code-work-fix', 'Ask to fix') : ''}</div>` +
    (findings.length
      ? `<ul class="work-remarks">${findings.map((one) => `<li><strong>${e(where(one))}</strong><span>${e(one.text)}</span></li>`).join('')}</ul>`
      : '')
  );
}

function usedWords({ replies, seconds, tokens }: SessionWork['used']): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const size = tokens >= 10_000 ? `${Math.round(tokens / 1000)}k` : String(tokens);
  return [replies === 1 ? '1 reply' : `${replies} replies`, `${minutes} min`]
    .concat(tokens ? `${size} tokens` : [])
    .join(' · ');
}

/** What a conversation of a project made in its copy, and the way to GitHub. */
export function workCard(
  work: SessionWork | undefined,
  diffs: ReadonlyMap<string, FolderDiff | null>,
  open: boolean,
  reading = '',
): string {
  if (!work || (!work.files.length && !work.pull)) return '';
  const { files, pull, unsent, used } = work;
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
    (files.length && unsent && !over ? look(work.review, reading) : '') +
    `<div class="plan-foot"><span>${e(said)}${used.replies ? `<small>${e(usedWords(used))}</small>` : ''}</span><span class="work-actions">` +
    (pull
      ? btn('code-work-pull', 'See pull request', { aria: `See pull request #${pull.number}` })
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

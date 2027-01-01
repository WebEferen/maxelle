import {
  agentNote,
  firstTemplates,
  projectLimits,
  type Project,
  type ReplyTemplate,
} from '@maxelle/core';
import { field, icon, input, menu } from '@maxelle/design-system';
import type {
  MergeWay,
  ProjectItem,
  ProjectPullView,
  PullFile,
  PullReading,
  PullRemark,
  PullVerdict,
} from '../../../../packages/code/github-types.js';
import { renderMarkdown } from '../markdown.js';
import { relativeTime } from '../relative-time.js';
import { action as btn, escapeText as e } from '../view-helpers.js';

const maxLines = 800;

export interface PatchLine {
  kind: 'same' | 'added' | 'removed' | 'hunk';
  text: string;
  /** Where a remark about it goes. 0 on a line that takes none. */
  line: number;
  side: PullRemark['side'];
}
/** Numbers the lines of a patch the way GitHub counts them. */
export function patchLines(patch: string): PatchLine[] {
  let before = 0;
  let after = 0;
  return patch.split('\n').flatMap((row): PatchLine[] => {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(row);
    if (hunk) {
      before = Number(hunk[1]);
      after = Number(hunk[2]);
      return [{ kind: 'hunk', text: hunk[3]!.trim(), line: 0, side: 'new' }];
    }
    const text = row.slice(1);
    if (row[0] === '+') return [{ kind: 'added', text, line: after++, side: 'new' }];
    if (row[0] === '-') return [{ kind: 'removed', text, line: before++, side: 'old' }];
    if (row[0] !== ' ') return [];
    before++;
    return [{ kind: 'same', text, line: after++, side: 'new' }];
  });
}

export interface ItemShown {
  project: Project;
  number: number;
  /** Known from the list before GitHub answered. */
  kind: 'issue' | 'pull';
  title: string;
  item: ProjectItem | undefined;
  pull: ProjectPullView | undefined;
  opened: ReadonlySet<string>;
  /** The line a remark is being written about. */
  line: { path: string; line: number; side: PullRemark['side'] } | undefined;
  remarks: readonly (PullRemark & { by: string })[];
  reading: PullReading | undefined;
  verdict: PullVerdict;
  /** What the reply box starts with. `turn` changes when it is filled anew. */
  reply: { text: string; turn: number; by: string };
  /** The agent that would read or write, and where it runs. */
  helper: { name: string; where: string };
  working: string;
  problem: string;
}

const ago = (at: string, now: Date) => {
  const text = relativeTime(at, now);
  return text === 'now' ? 'just now' : text;
};
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const words = {
  passed: 'passed',
  failed: 'failed',
  running: 'running',
  waiting: 'waiting',
  other: 'ended',
} as const;
const verdictWords = {
  approve: 'approved',
  changes: 'asked for changes',
  comment: 'reviewed',
  other: 'reviewed',
} as const;
const kinds = { added: 'New', modified: 'Changed', deleted: 'Deleted', renamed: 'Moved' };
export const lineId = (path: string, side: string, line: number) => `${side}:${line}:${path}`;

function remarkForm(at: string): string {
  return `<form id="project-remark" class="pull-remark-form" data-drafts data-key="${e('remark:' + at)}" data-id="${e(at)}"><textarea name="text" rows="2" maxlength="8000" required aria-label="Your remark about this line"></textarea><div class="code-actions"><button type="submit" class="jx-button jx-button--secondary">Add remark</button>${btn('item-line', 'Cancel', { variant: 'ghost', className: '' })}</div></form>`;
}

function fileDiff(file: PullFile, shown: ItemShown): string {
  if (!file.patch) return '<p class="folder-note">GitHub does not show this file here.</p>';
  const lines = patchLines(file.patch);
  const marks = { added: '+', removed: '−', same: ' ' };
  let first = true;
  const rows = lines.slice(0, maxLines).map(({ kind, text, line, side }) => {
    if (kind === 'hunk') return `<span data-kind="gap">${text ? e(text) : '⋯'}</span>`;
    const id = lineId(file.path, side, line);
    const own = shown.remarks.filter(
      (one) => one.path === file.path && one.line === line && one.side === side,
    );
    const writing =
      shown.line?.path === file.path && shown.line.line === line && shown.line.side === side;
    const tab = first ? 0 : -1;
    first = false;
    return (
      `<button type="button" data-kind="${kind}" data-action="item-line" data-id="${e(id)}" tabindex="${tab}" aria-expanded="${writing}"><i>${line}</i>${kind === 'same' ? ' ' : `<span class="sr-only">${kind} </span><b aria-hidden="true">${marks[kind]}</b>`} ${e(text)}</button>` +
      own.map((one) => `<p class="pull-remark">${e(one.text)}</p>`).join('') +
      (writing ? remarkForm(id) : '')
    );
  });
  return `<div class="folder-diff pull-diff" role="group" aria-label="${e('Changes in ' + file.path + '. Choose a line to write about it.')}">${rows.join('')}${lines.length > maxLines ? '<span data-kind="gap">The rest is on GitHub</span>' : ''}</div>`;
}

function fileRow(file: PullFile, shown: ItemShown): string {
  const { path, from, kind, added, removed } = file;
  const open = shown.opened.has(path);
  const size = added || removed ? ` +${added} −${removed}` : '';
  return `<li data-key="${e('file:' + path)}"><button type="button" class="folder-file" data-action="item-file" data-id="${e(path)}" aria-expanded="${open}">${icon('right')}<span>${e(from ? `${from} → ${path}` : path)}</span><small>${kinds[kind]}${size}</small></button>${open ? fileDiff(file, shown) : ''}</li>`;
}

function second(shown: ItemShown, pull: ProjectPullView): string {
  const { reading, helper } = shown;
  if (!reading || reading.head !== pull.head)
    return `<div class="pull-read"><span>${reading ? 'New changes came since ' + e(reading.by) + ' read it.' : e(helper.name) + ' can read it for you, with ' + e(helper.where) + '.'}</span>${btn('item-read', `Ask ${helper.name} to read it`, { disabled: !!shown.working })}</div>`;
  const found = reading.findings.length;
  return `<div class="pull-read"><div><strong>${e(reading.by)} read it</strong><p>${e(reading.summary || (found ? '' : 'Nothing looks wrong.'))}</p><small>${found ? `${count(found, 'remark')} added below. Keep what you agree with.` : 'No remarks.'}${reading.unread ? ` ${count(reading.unread, 'file')} could not be shown.` : ''}</small></div></div>`;
}

function talk(shown: ItemShown, item: ProjectItem, now: Date): string {
  const entries = [
    ...item.comments.map(({ author, at, body }) => ({ author, at, body, about: '' })),
    ...(shown.pull?.reviews ?? []).map(({ author, at, body, verdict }) => ({
      author,
      at,
      body,
      about: verdictWords[verdict],
    })),
    ...(shown.pull?.remarks ?? []).map(({ author, at, body, path, line }) => ({
      author,
      at,
      body,
      about: path + (line ? ':' + line : ''),
    })),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const entry = (who: string, at: string, about: string, body: string, key: string) =>
    `<li><p class="pull-who"><strong>${e(who || 'Somebody')}</strong><small>${e([about, at ? ago(at, now) : ''].filter(Boolean).join(' · '))}</small></p>${body ? `<div class="pull-words">${renderMarkdown(body, key)}</div>` : ''}</li>`;
  return `<ol class="pull-talk" aria-label="Conversation on GitHub">${entry(item.author, '', 'wrote', item.body || '_Nothing is written here._', 'item-body')}${item.cut ? '<li><p class="empty">Older comments are on GitHub.</p></li>' : ''}${entries.map(({ author, at, about, body }, index) => entry(author, at, about, body, 'item-' + index)).join('')}</ol>`;
}

const where = ({ path, line }: { path: string; line: number }) => `${path}:${line}`;

function replyBox(shown: ItemShown): string {
  const { project, pull, remarks, reply, verdict, helper, kind } = shown;
  const choices = (
    [
      ['comment', 'Comment'],
      ['approve', 'Approve'],
      ['changes', 'Ask for changes'],
    ] as const
  )
    .map(
      ([id, label]) =>
        `<button type="button" class="code-tab" data-action="item-verdict" data-id="${id}" aria-pressed="${verdict === id}">${label}</button>`,
    )
    .join('');
  const helped = !project.unsigned && (reply.by || remarks.some(({ by }) => by));
  const label =
    kind === 'issue' || (verdict === 'comment' && !remarks.length)
      ? 'Post comment'
      : verdict === 'approve'
        ? 'Approve'
        : verdict === 'changes'
          ? 'Ask for changes'
          : 'Send review';
  const templates = menu({
    label: 'Templates',
    icon: icon('note'),
    className: 'pull-templates',
    items: [
      ...(project.templates ?? firstTemplates).map(({ id, name }) => ({
        label: name,
        action: 'item-template',
        id,
      })),
      { label: 'Change templates', action: 'project-templates', id: project.id },
    ],
  });
  return (
    `<section aria-labelledby="item-reply"><h2 id="item-reply">Your answer</h2><form id="project-reply" class="stack" data-drafts data-key="reply:${e(project.id)}.${shown.number}.${reply.turn}">` +
    (pull && !pull.own
      ? `<div class="code-tabs" role="group" aria-label="Kind of review">${choices}</div>`
      : '') +
    (remarks.length
      ? `<ul class="pull-remarks" aria-label="Remarks that go with it">${remarks.map((one, index) => `<li><div><strong>${e(where(one) + (one.by ? ' · ' + one.by : ''))}</strong><span>${e(one.text)}</span></div>${btn('item-drop', '', { id: String(index), className: 'icon-button', aria: `Remove the remark about ${where(one)}`, pictogram: 'close' })}</li>`).join('')}</ul>`
      : '') +
    `<textarea name="body" rows="4" maxlength="20000" aria-label="What you want to say">${e(reply.text)}</textarea>` +
    (helped ? `<p class="small muted">Ends with “${e(agentNote.replaceAll('_', ''))}”</p>` : '') +
    `<div class="code-actions">${templates}${btn('item-draft', `Draft with ${helper.name}`, { variant: 'ghost', className: '', disabled: !!shown.working })}<span class="pull-send">${pull?.room ? btn('item-fix', 'Pass to the conversation') : ''}<button type="submit" class="jx-button jx-button--primary"${shown.working ? ' disabled' : ''}>${label}</button></span></div></form></section>`
  );
}

function mergeBar(pull: ProjectPullView): string {
  const said = pull.draft
    ? 'It is still a draft. Its author finishes it on GitHub first.'
    : pull.merge === 'conflict'
      ? `It conflicts with ${pull.base}. Solve that first.`
      : pull.merge === 'blocked'
        ? 'The repository asks for something first, such as a review or passing checks.'
        : pull.checks.some(({ state }) => state === 'failed')
          ? 'Some checks failed.'
          : pull.merge === 'unknown'
            ? 'GitHub is still checking whether it can be merged.'
            : 'It can be merged.';
  const may = pull.mayWrite && !pull.draft && pull.merge !== 'conflict' && pull.ways.length;
  return `<div class="pull-merge"><span>${e(pull.mayWrite ? said : 'This account may not merge here.')}</span>${may ? btn('item-merge', 'Merge…', { variant: 'primary', className: '' }) : ''}</div>`;
}

export function itemPage(shown: ItemShown, now = new Date()): string {
  const { project, number, kind, item, pull } = shown;
  const target = `${kind}:${project.id}.${number}`;
  const open = item?.state === 'open';
  const options = menu({
    label: '',
    icon: icon('more'),
    className: 'doc-menu',
    attrs: { 'aria-label': `Options for #${number}` },
    items: [
      { label: 'Open on GitHub', action: 'project-github', id: target },
      ...(open
        ? [
            {
              label: kind === 'pull' ? 'Close without merging' : 'Close',
              action: 'item-close',
              id: '',
            },
          ]
        : []),
    ],
  });
  const about = [
    '#' + number,
    kind === 'pull' ? 'Pull request' : 'Issue',
    item ? item.state : '',
    pull ? `${pull.branch}${pull.fork ? ' from a fork' : ''} into ${pull.base}` : '',
  ].filter(Boolean);
  const checks = pull?.checks.length
    ? `<ul class="pull-checks" aria-label="Checks">${pull.checks.map(({ name, state }) => `<li><span class="code-run" data-state="${state}" aria-hidden="true"></span>${e(name)} ${words[state]}</li>`).join('')}</ul>`
    : '';
  const changes = pull
    ? `<section aria-labelledby="item-changes"><h2 id="item-changes">${count(pull.files.length, 'file')}${pull.more ? ' and more' : ''} changed</h2>${open ? second(shown, pull) : ''}<ul class="pull-files">${pull.files.map((file) => fileRow(file, shown)).join('')}</ul></section>`
    : '';
  return (
    `<header class="studio-head code-head">${btn('project-open', '', { id: project.id, className: 'icon-button', aria: 'Back to ' + project.name, pictogram: 'left' })}<h1>${e(item?.title ?? shown.title)}</h1>${open ? btn('project-chat', kind === 'pull' ? 'Talk about it' : 'Work on it', { id: target }) : ''}${options}</header>` +
    `<p class="page-lead code-about">${e(about.join(' · '))}</p>` +
    (shown.working
      ? `<p class="code-working" role="status"><i aria-hidden="true"></i>${e(shown.working)}…</p>`
      : '') +
    (shown.problem ? `<p class="code-problem" role="alert">${e(shown.problem)}</p>` : '') +
    (item
      ? checks +
        talk(shown, item, now) +
        changes +
        (open ? replyBox(shown) + (pull ? mergeBar(pull) : '') : '')
      : shown.problem
        ? ''
        : '<p class="empty" role="status">Asking GitHub…</p>')
  );
}

const submit = (label: string) =>
  `<p class="code-problem" role="alert"></p><div class="actions">${btn('close', 'Cancel')}<button type="submit" class="jx-button jx-button--primary">${label}</button></div>`;
const wayWords: Record<MergeWay, string> = {
  squash: 'Squash into one commit',
  merge: 'Keep the commits, with a merge commit',
  rebase: 'Put the commits on top, one by one',
};
const choice = (name: string, options: readonly (readonly [string, string])[]) =>
  `<fieldset class="pull-choice">${options.map(([value, label], index) => `<label class="work-check"><input type="radio" name="${name}" value="${value}"${index ? '' : ' checked'}><span>${label}</span></label>`).join('')}</fieldset>`;

export function mergeForm(pull: ProjectPullView, number: number, repo: string): string {
  const failed = pull.checks.filter(({ state }) => state === 'failed').map(({ name }) => name);
  return `<form id="project-merge" class="stack"><p>#${number} goes into ${e(pull.base)} of ${e(repo)}, exactly as you see it here (version ${e(pull.head.slice(0, 7))}).</p>${failed.length ? `<p class="work-risk">These checks failed: ${e(failed.join(', '))}</p>` : ''}${choice(
    'way',
    pull.ways.map((way) => [way, wayWords[way]] as const),
  )}${submit('Merge')}</form>`;
}
export const closeForm = (kind: 'issue' | 'pull', number: number): string =>
  `<form id="project-close" class="stack"><p>${kind === 'pull' ? `#${number} closes and nothing of it is merged. Its branch stays, and it can be opened again on GitHub.` : `#${number} closes for everyone. It can be opened again on GitHub.`}</p>${
    kind === 'issue'
      ? choice('reason', [
          ['completed', 'It is done'],
          ['not_planned', 'It is not planned'],
        ])
      : ''
  }${submit('Close')}</form>`;

const did = {
  opened: 'Opened',
  sent: 'Sent changes to',
  commented: 'Commented on',
  reviewed: 'Reviewed',
  closed: 'Closed',
  merged: 'Merged',
} as const;
export function journal({ log = [] }: Project, now = new Date()): string {
  if (!log.length)
    return '<p class="empty">Nothing went out to GitHub from here yet. Every comment, review, merge and closing is noted here.</p>';
  return `<p class="small muted">Everything you sent to GitHub from Maxelle, the newest first. The last ${projectLimits.log} are kept.</p><ul class="code-list pull-journal">${[
    ...log,
  ]
    .reverse()
    .map(
      ({ at, what, number, title, by }) =>
        `<li><span class="code-copy"><strong>${did[what]} #${number} ${e(title)}</strong><small>${e(`You${by ? `, prepared by ${by}` : ''} · ${ago(at, now)}`)}</small></span></li>`,
    )
    .join('')}</ul>`;
}

export function templateList({ id, templates = [...firstTemplates] }: Project): string {
  return `<p class="small muted">Ready answers for issues and pull requests. An agent fits them to the conversation when you ask.</p><ul class="code-list">${templates
    .map(
      (one) =>
        `<li><button type="button" class="code-row" data-action="project-template" data-id="${e(`${id}:${one.id}`)}"><span class="code-copy"><strong>${e(one.name)}</strong><small>${e(one.text)}</small></span></button></li>`,
    )
    .join(
      '',
    )}</ul><div class="actions">${btn('project-template', 'New template', { id: id + ':' })}</div>`;
}
export function templateForm(projectId: string, template: ReplyTemplate | undefined): string {
  return `<form id="project-template" class="stack" data-id="${e(projectId)}" data-template="${e(template?.id ?? '')}">${field(
    'Name',
    input({
      name: 'name',
      value: template?.name ?? '',
      attrs: { required: true, maxlength: 60, autocomplete: 'off' },
    }),
  )}${field(
    'Text',
    `<textarea name="text" rows="6" maxlength="${projectLimits.template}" required>${e(template?.text ?? '')}</textarea>`,
  )}<div class="actions">${template ? btn('project-template-drop', 'Remove', { id: `${projectId}:${template.id}` }) : ''}<button type="submit" class="jx-button jx-button--primary">Save</button></div></form>`;
}

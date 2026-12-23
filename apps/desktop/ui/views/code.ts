import type { Message, Workspace } from '@maxelle/core';
import { button, field, icon, menu, select, titleBlock } from '@maxelle/design-system';
import type {
  CodeChange,
  CodeDiff,
  CodeProcess,
  CodeProject,
  CodeTask,
  CodeTaskState,
} from '../../../../packages/code/types.js';
import type { Plan } from '../../../../packages/sync/plan.js';
import { relativeTime } from '../relative-time.js';
import { action as btn, escapeText as e } from '../view-helpers.js';
import { guide, line } from './empty.js';
import { premiumRow } from './plan.js';
import { studioHead } from './shared.js';
import { switchRow } from './switches.js';

export const stateNames: Record<CodeTaskState, string> = {
  running: 'Working',
  waiting: 'Needs you',
  paused: 'Paused',
  review: 'Ready to look at',
  done: 'Done',
  stopped: 'Stopped',
  failed: 'Failed',
  interrupted: 'Interrupted',
};

const badge = (state: CodeTaskState) =>
  `<span class="code-state" data-state="${state}">${stateNames[state]}</span>`;

export function codeSettings(plan: Plan, on: boolean, native: boolean): string {
  const about =
    'An agent works on a folder of yours, in a copy. You watch, and nothing changes until you accept.';
  if (!native) return `<p class="set-lead">${about} It needs the desktop app.</p>`;
  return (
    `<p class="set-lead">${about}</p>` +
    (plan === 'basic'
      ? premiumRow(plan, 'Code tab', 'Comes with Premium and Ultimate.')
      : `<div class="set-panel">${switchRow('code', 'Show the Code tab', 'It appears in the sidebar. Turning it off stops everything it runs.', on)}</div>`)
  );
}

const emptyCode = guide({
  id: 'code',
  title: 'No project yet',
  steps: [
    ['Add a folder', 'One project. Your files stay as they are.'],
    ['Say what done means', 'A check command, such as your tests, decides.'],
    ['Accept what you like', 'See every change, keep it or leave it.'],
  ],
  art: `<g fill="none" stroke="#6b6b6b" stroke-width="1.5" stroke-dasharray="2 6" stroke-linecap="round"><path d="M128 100h48"/><path d="M384 176h44"/></g>
  <rect x="8" y="76" width="118" height="48" rx="18" fill="#2d2d2d"/>${line(26, 92, 80, '#a6a6a6')}${line(26, 104, 52, '#6e6e6e')}
  <rect x="178" y="24" width="208" height="180" rx="16" fill="url(#code-paper)" stroke="#5a5a5a"/>
  <g fill="#6b6b6b"><circle cx="196" cy="42" r="4"/><circle cx="210" cy="42" r="4"/><circle cx="224" cy="42" r="4"/></g>
  ${line(196, 64, 70, '#8d8d8d')}${line(208, 80, 112)}
  <rect x="186" y="94" width="192" height="18" rx="5" fill="#fff" fill-opacity=".05"/><path d="M193 103h8" stroke="#8d8d8d" stroke-width="2"/>${line(208, 100, 96, '#777')}
  <rect x="186" y="116" width="192" height="18" rx="5" fill="#fff" fill-opacity=".16"/><path d="M193 125h8M197 121v8" stroke="#f0f0f0" stroke-width="2"/>${line(208, 122, 128, '#f2f2f2')}
  ${line(208, 148, 88)}${line(196, 164, 54, '#8d8d8d')}${line(196, 184, 120)}
  <rect x="236" y="214" width="150" height="44" rx="12" fill="#161616" stroke="#454545"/><path d="M250 228l7 7-7 7" fill="none" stroke="#cfcfcf" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>${line(264, 233, 72, '#8d8d8d')}<circle cx="366" cy="236" r="5" fill="#f0f0f0"/>
  <circle cx="452" cy="176" r="24" fill="#f0f0f0"/><path d="M442 176l7 7 13-15" fill="none" stroke="#1b1b1b" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
  <image href="./assets/maxelle-head.png" x="430" y="50" width="64" height="64"/>`,
});

function projectBlock(project: CodeProject, now: Date): string {
  const tasks = project.tasks
    .map(
      (task) =>
        `<li data-key="task:${e(task.id)}"><button type="button" class="code-row" data-action="code-open" data-id="${e(task.id)}"><span class="code-row-title">${e(task.title)}</span><span class="code-row-about">${e(relativeTime(task.updatedAt, now))}, round ${task.round}</span>${badge(task.state)}</button></li>`,
    )
    .join('');
  return `<section class="code-project" data-key="project:${e(project.id)}" aria-labelledby="code-p-${e(project.id)}">
    <header><span><h2 id="code-p-${e(project.id)}">${e(project.name)}</h2><p class="code-path">${e(project.path)}</p></span>
    ${button({ label: 'New task', variant: 'secondary', attrs: { 'data-action': 'code-new', 'data-id': project.id, 'aria-label': 'New task in ' + project.name } })}
    ${menu({
      label: '',
      icon: icon('more'),
      attrs: { 'aria-label': 'Options for ' + project.name },
      items: [
        ...(project.rules.length
          ? [{ label: 'Allowed commands', action: 'code-rules', id: project.id }]
          : []),
        { label: 'Remove project', action: 'code-remove', id: project.id },
      ],
    })}</header>
    ${tasks ? `<ul>${tasks}</ul>` : '<p class="code-none">No tasks yet.</p>'}</section>`;
}

export function projectList(projects: readonly CodeProject[] | undefined, now: Date): string {
  if (!projects) return '<p class="code-none" role="status">Loading your projects…</p>';
  if (!projects.length) return emptyCode;
  return projects.map((project) => projectBlock(project, now)).join('');
}

export function codeList(body: string): string {
  return `<section class="page studio-page code-page" data-key="page:code">${studioHead(
    'Code',
    btn('code-add', 'Add a project', { className: 'studio-cta', pictogram: 'plus' }),
  )}<p class="page-lead">An agent works on your project in a copy. You watch, and your files change only when you accept.</p>${body}</section>`;
}

export function agentsFor(state: Workspace): { value: string; label: string }[] {
  return state.agents.map((agent) => ({ value: agent.id, label: agent.name }));
}

export function taskForm(
  state: Workspace,
  projects: readonly CodeProject[],
  chosen: string,
  checks: readonly string[],
  goal: string,
): string {
  return `<form id="code-task-form" class="code-form">
    ${projects.length > 1 ? field('Project', select({ name: 'project', value: chosen, options: projects.map(({ id, name }) => ({ value: id, label: name })) })) : `<input type="hidden" name="project" value="${e(chosen)}">`}
    ${field('What should be done?', `<textarea name="goal" rows="3" maxlength="4000" required>${e(goal)}</textarea>`)}
    ${field('How to tell it is done (optional)', '<textarea name="done" rows="2" maxlength="2000"></textarea>')}
    ${field('Check command (optional)', `<input class="jx-input" name="check" maxlength="600" list="code-checks" autocomplete="off" spellcheck="false" placeholder="${e(checks[0] ?? 'npm test')}">`)}
    <datalist id="code-checks">${checks.map((check) => `<option value="${e(check)}"></option>`).join('')}</datalist>
    <p class="set-hint">The check runs after every round, and only its result ends the work. Without one, you judge.</p>
    ${field('Agent', select({ name: 'agent', value: 'niko', options: agentsFor(state) }))}
    <div class="code-pair">${field('At most rounds', '<input class="jx-input" type="number" name="rounds" min="1" max="50" value="12">')}${field('At most minutes', '<input class="jx-input" type="number" name="minutes" min="1" max="240" value="60">')}</div>
    <div class="form-actions">${btn('close', 'Cancel', { variant: 'ghost' })}<button type="submit" class="jx-button jx-button--primary primary">Start</button></div></form>`;
}

export const consentBody = (project: string, provider: string): string =>
  `<p>To work on it, the agent sends parts of the files in <strong>${e(project)}</strong>, and what commands print, to <strong>${e(provider)}</strong>. Files that look like secrets are not read.</p>` +
  `<p class="set-hint">You are asked once for this project and this provider. A model on this computer sends nothing away.</p>` +
  `<div class="form-actions">${btn('close', 'Not now', { variant: 'ghost' })}${btn('code-allow', 'Allow', { variant: 'primary' })}</div>`;

export const confirmBody = (text: string, action: string, id: string, label: string): string =>
  `<p>${e(text)}</p><div class="form-actions">${btn('close', 'Keep it', { variant: 'ghost' })}${btn(action, label, { id, variant: 'primary' })}</div>`;

export const rulesBody = (project: CodeProject): string =>
  `<p>These run in ${e(project.name)} without asking, inside the sandbox.</p><ul class="code-rules">${project.rules.map((rule) => `<li><code>${e(rule)}</code></li>`).join('')}</ul>` +
  `<div class="form-actions">${btn('close', 'Keep them', { variant: 'ghost' })}${btn('code-forget', 'Ask again for all', { id: project.id, variant: 'primary' })}</div>`;

export const taskHead = (task: CodeTask): string => {
  const busy = task.state === 'running' || task.state === 'waiting';
  return `<div class="code-actions">${badge(task.state)}<span class="code-round">Round ${task.round} of ${task.maxRounds}</span>${
    busy
      ? btn('code-stop', 'Stop', { className: 'studio-secondary' })
      : (task.state === 'done' ? '' : btn('code-finish', 'It is done', { variant: 'ghost' })) +
        btn('code-delete', 'Remove task', { variant: 'ghost' })
  }</div>`;
};

export function askBox(task: CodeTask): string {
  const { ask } = task;
  if (!ask) return '';
  const answers =
    ask.kind === 'stall'
      ? btn('code-answer', 'Stop here', { id: 'no', variant: 'ghost' }) +
        btn('code-answer', 'Go on', { id: 'once', variant: 'primary' })
      : btn('code-answer', 'No', { id: 'no', variant: 'ghost' }) +
        (ask.remember ? btn('code-answer', 'Always for this project', { id: 'project' }) : '') +
        btn('code-answer', 'Allow once', { id: 'once', variant: 'primary' });
  return `<section class="code-ask" aria-labelledby="code-ask-h"><h2 id="code-ask-h">${ask.kind === 'stall' ? 'No progress' : 'May I?'}</h2><p>${e(ask.text)}</p>${
    ask.command ? `<pre tabindex="0" aria-label="Command">${e(ask.command)}</pre>` : ''
  }<div class="code-answers">${answers}</div></section>`;
}

export const goalBox = (task: CodeTask): string =>
  `<p class="code-goal">${e(task.goal)}</p><dl class="code-facts">${
    task.done ? `<dt>Done when</dt><dd>${e(task.done)}</dd>` : ''
  }<dt>Check</dt><dd>${task.check ? `<code>${e(task.check)}</code>` : 'You judge the result'}</dd><dt>Agent</dt><dd>${e(task.agent)}</dd></dl>${
    task.notes.length
      ? `<ul class="code-notes">${task.notes.map((note) => `<li>${e(note)}</li>`).join('')}</ul>`
      : ''
  }`;

export function progressBox(task: CodeTask, unfolded = false): string {
  const check = task.lastCheck;
  const idle = task.state !== 'running' && task.state !== 'waiting';
  return (
    (task.reason ? `<p class="code-reason">${e(task.reason)}</p>` : '') +
    (task.plan.length
      ? `<h2 class="code-label">Plan</h2><ol class="code-plan">${task.plan.map((item) => `<li>${e(item)}</li>`).join('')}</ol>`
      : '') +
    (check
      ? `<h2 class="code-label">Last check</h2><details class="code-check"${unfolded ? ' open' : ''}><summary>${check.ok ? 'Passed' : `Failed with exit code ${check.code}`}, round ${check.round}</summary><pre tabindex="0" data-scroll="check" aria-label="Output of the check">${e(check.output)}</pre></details>`
      : '') +
    (task.text && idle
      ? `<h2 class="code-label">${e(task.agent)} says</h2><p class="code-said">${e(task.text)}</p>`
      : '')
  );
}

export const stepsBox = (task: CodeTask): string =>
  task.steps.length
    ? `<h2 class="code-label">Steps</h2><ol class="code-steps" tabindex="0" data-scroll="steps" aria-label="Steps">${task.steps.map((item) => `<li>${e(item)}</li>`).join('')}</ol>`
    : '';

export const moreBox = (task: CodeTask): string =>
  task.state === 'running' || task.state === 'waiting'
    ? ''
    : `<form id="code-more-form" class="code-more">${field(task.state === 'review' && !task.check ? 'Not done yet? Say what is missing' : 'Something to add (optional)', '<textarea name="note" rows="2" maxlength="2000"></textarea>')}<button type="submit" class="jx-button jx-button--secondary soft">Continue</button></form>`;

const changeKind = { added: 'New', modified: 'Changed', deleted: 'Deleted' } as const;

function diffView(diff: CodeDiff | undefined, path: string): string {
  if (!diff || diff.path !== path) return '<p class="code-none">Loading the changes…</p>';
  if (diff.binary) return '<p class="code-none">Not a text file, or too large to show.</p>';
  if (!diff.lines.length)
    return '<p class="code-none">Only the line endings or rights changed.</p>';
  const names = { added: 'Added: ', removed: 'Removed: ', same: '', gap: '' };
  const marks = { added: '+', removed: '-', same: ' ', gap: ' ' };
  return `<pre class="code-diff" tabindex="0" role="region" data-scroll="diff" aria-label="Changes in ${e(path)}">${diff.lines
    .map(({ kind, text }) =>
      kind === 'gap'
        ? '<span class="gap">⋯</span>'
        : `<span class="${kind}"><i aria-hidden="true">${marks[kind]}</i>${names[kind] ? `<span class="sr-only">${names[kind]}</span>` : ''}${e(text) || ' '}</span>`,
    )
    .join(
      '',
    )}${diff.truncated ? '<span class="gap">The rest is too long to show.</span>' : ''}</pre>`;
}

export function changesBox(task: CodeTask, open: string, diff: CodeDiff | undefined): string {
  const pending = task.changes.filter((change) => change.state !== 'accepted');
  const busy = task.state === 'running' || task.state === 'waiting';
  const one = (change: CodeChange) => {
    const shown = change.path === open;
    const { path, state } = change;
    const act = (action: string, label: string, variant: 'primary' | 'ghost' | 'secondary') =>
      button({
        label,
        variant,
        attrs: { 'data-action': action, 'data-id': path, 'aria-label': `${label} ${path}` },
      });
    return `<li data-state="${state}"><button type="button" class="code-file" data-action="code-diff" data-id="${e(path)}" aria-expanded="${shown}">${icon('right')}<span class="code-name">${e(path)}</span><span class="code-count">${changeKind[change.kind]}${
      state === 'accepted'
        ? ', accepted'
        : change.binary
          ? ''
          : `, +${change.added} -${change.removed}`
    }</span></button>${
      shown
        ? `${state === 'conflict' ? '<p class="code-conflict">You changed this file since the copy was made, so accepting leaves yours as it is.</p>' : ''}${diffView(diff, path)}<div class="code-file-actions">${
            change.kind === 'deleted' ? '' : act('code-file', 'Whole file', 'ghost')
          }${change.canUndo && !busy ? act('code-undo', 'Undo', 'secondary') : ''}${
            state === 'accepted' || busy
              ? ''
              : act('code-discard', 'Discard', 'ghost') +
                (state === 'conflict' ? '' : act('code-accept', 'Accept', 'primary'))
          }</div>`
        : ''
    }</li>`;
  };
  return `<header><h2 id="code-changes-h">Changes</h2>${
    pending.length
      ? `<span class="code-count">${pending.length} waiting</span>${
          busy
            ? ''
            : btn('code-discard-all', 'Discard all', { variant: 'ghost' }) +
              btn('code-accept', 'Accept all', { variant: 'primary' })
        }`
      : ''
  }</header>${
    task.changes.length
      ? `<ul class="code-changes">${task.changes.map(one).join('')}</ul>`
      : '<p class="code-none">Nothing changed yet. Your own files are as you left them.</p>'
  }`;
}

export function processBox(processes: readonly CodeProcess[]): string {
  if (!processes.length) return '';
  return `<h2>Processes</h2><ul class="code-processes">${processes
    .map((process) => {
      const running = process.state === 'running';
      const act = (action: string, label: string) =>
        button({
          label,
          variant: 'ghost',
          attrs: {
            'data-action': action,
            'data-id': process.id,
            'aria-label': `${label} ${process.name}`,
          },
        });
      return `<li><header><span><strong>${e(process.name)}</strong> <code>${e(process.command)}</code></span><span class="code-count">${running ? 'Running' : process.stopped ? 'Stopped' : `Ended with code ${process.code ?? 1}`}, started ${e(new Date(process.startedAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }))}</span>${
        process.url && running ? act('code-url', 'Open') : ''
      }${running ? act('code-process-stop', 'Stop') : ''}${act('code-process-again', 'Start again')}</header><pre tabindex="0" data-scroll="p:${e(process.id)}" aria-label="Output of ${e(process.name)}">${e(process.output) || 'No output yet.'}</pre></li>`;
    })
    .join('')}</ul>`;
}

export function taskPage(task: CodeTask, parts: (name: string) => string): string {
  return `<section class="page studio-page code-page" data-key="page:code:${e(task.id)}" data-drafts>
    <p class="code-back">${btn('code-back', 'All projects', { variant: 'ghost', pictogram: 'right' })}</p>
    ${titleBlock(task.projectName)}
    ${parts('head')}
    <div class="code-columns"><section class="code-progress" aria-label="Goal and progress">${parts('ask')}${parts('goal')}${parts('progress')}${parts('steps')}${parts('more')}</section>
    <section class="code-side" aria-labelledby="code-changes-h">${parts('changes')}</section></div>
    ${parts('processes')}</section>`;
}

export const loadingTask = `<section class="page studio-page code-page">${titleBlock('Code')}<p class="code-none" role="status">Loading the task…</p></section>`;

/** Work an agent offered in a conversation. Nothing starts without the person. */
export function codeCard(state: Workspace, message: Message, on: boolean): string {
  const { code } = message;
  if (!code || code.state === 'dismissed') return '';
  if (code.state === 'started') return '<p class="recall-done">You set this up in Code.</p>';
  const agent = state.agents.find((entry) => entry.id === message.agentId)?.name ?? 'This agent';
  return `<section class="plan-card" data-state="proposed" aria-label="Code task">
    <p class="recall-ask"><strong>${e(agent)} can work on this in Code</strong>
    <small>${on ? 'You choose the project and start it. Nothing changes in your files until you accept.' : 'Turn on the Code tab in Settings first.'}</small></p>
    <ul><li><span class="plan-icon">${icon('code')}</span><span class="plan-copy"><strong>${e(code.task)}</strong></span></li></ul>
    <div class="plan-foot">${btn('code-offer-no', 'Not now', { id: message.id })}${btn('code-offer', on ? 'Set up' : 'Open Settings', { id: message.id, className: 'primary' })}</div></section>`;
}

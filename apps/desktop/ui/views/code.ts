import type { Agent, Message, Workspace } from '@maxelle/core';
import { button, icon, menu, select } from '@maxelle/design-system';
import type {
  CodeAsk,
  CodeChat,
  CodeChatState,
  CodeGoal,
  CodeMessage,
  CodeProject,
  CodeTodoState,
} from '../../../../packages/code/types.js';
import type { Plan } from '../../../../packages/sync/plan.js';
import { composer } from '../composer.js';
import { renderMarkdown, renderPlain } from '../markdown.js';
import { relativeTime } from '../relative-time.js';
import { action as btn, agentArt, escapeText as e } from '../view-helpers.js';
import { guide, line } from './empty.js';
import { premiumRow } from './plan.js';
import { face, studioHead } from './shared.js';
import { switchRow } from './switches.js';

export const stateNames: Record<CodeChatState, string> = {
  idle: '',
  queued: 'Waiting its turn',
  running: 'Working',
  waiting: 'Needs you',
  paused: 'Paused',
  review: 'To review',
  done: 'Done',
  stopped: 'Stopped',
  failed: 'Failed',
  interrupted: 'Interrupted',
};
const todoNames: Record<CodeTodoState, string> = {
  todo: 'To do',
  working: 'Working',
  waiting: 'Needs you',
  review: 'To review',
  done: 'Done',
};

const badge = (state: string, name: string) =>
  name ? `<span class="code-state" data-state="${state}">${name}</span>` : '';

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
    ['Open a chat', 'Ask about the code, or say what to change.'],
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

/** What of a project is working or needs the person, in a few words. */
function busyLine(project: CodeProject): string {
  const count = (state: CodeChatState) => project.chats.filter((c) => c.state === state).length;
  return (['waiting', 'running', 'queued', 'review'] as const)
    .flatMap((state) => {
      const found = count(state);
      return found ? [badge(state, `${found} ${stateNames[state].toLowerCase()}`)] : [];
    })
    .join('');
}

export function projectList(projects: readonly CodeProject[] | undefined): string {
  if (!projects) return '<p class="code-none" role="status">Loading your projects…</p>';
  if (!projects.length) return emptyCode;
  return `<ul class="code-projects">${projects
    .map(
      (project) =>
        `<li data-key="project:${e(project.id)}"><button type="button" class="code-project" data-action="code-project" data-id="${e(project.id)}"><span class="code-project-name">${e(project.name)}</span><span class="code-path">${e(project.path)}${project.branch ? `, on ${e(project.branch)}` : ''}</span><span class="code-project-busy">${busyLine(project)}</span></button></li>`,
    )
    .join('')}</ul>`;
}

export function codeList(body: string): string {
  return `<section class="page studio-page code-page" data-key="page:code">${studioHead(
    'Code',
    btn('code-add', 'Add a project', { className: 'studio-cta', pictogram: 'plus' }),
  )}<p class="page-lead">An agent works on your project in a copy. You watch, and your files change only when you accept.</p>${body}</section>`;
}

export const loadingProject =
  '<section class="page studio-page code-page" data-key="page:code"><p class="code-none" role="status">Loading the project…</p></section>';

/** The column of a project. `open` is a chat, `new` or `overview`. */
export function projectColumn(project: CodeProject, open: string, now: Date): string {
  const current = (id: string) => (open === id ? ' aria-current="page"' : '');
  const chats = project.chats
    .map(
      (chat) =>
        `<li data-key="chat:${e(chat.id)}"><button type="button" class="code-nav" data-action="code-chat" data-id="${e(chat.id)}"${current(chat.id)}><span class="code-nav-title">${e(chat.title)}</span><span class="code-nav-about">${badge(chat.state, stateNames[chat.state]) || e(relativeTime(chat.updatedAt, now))}</span></button></li>`,
    )
    .join('');
  const tasks = project.tasks
    .filter((task) => task.state !== 'done')
    .map(
      (task) =>
        `<li data-key="todo:${e(task.id)}"><button type="button" class="code-nav" data-action="code-task" data-id="${e(task.id)}"><span class="code-nav-title">${e(task.title)}</span><span class="code-nav-about">${badge(task.state, todoNames[task.state])}</span></button></li>`,
    )
    .join('');
  return `<div class="code-column-head">${btn('code-back', 'All projects', { variant: 'ghost', pictogram: 'left', className: 'code-back' })}
    <h1>${e(project.name)}</h1><p class="code-path">${project.branch ? `${icon('branch')}${e(project.branch)}` : e(project.path)}</p>
    ${button({ label: 'New chat', variant: 'primary', icon: icon('plus'), className: 'code-new', attrs: { 'data-action': 'code-new', 'data-id': project.id } })}</div>
    <div class="code-column-list" data-scroll="column">
    <button type="button" class="code-nav" data-action="code-overview" data-id=""${current('overview')}><span class="code-nav-title">Overview</span></button>
    <h2>Chats</h2>${chats ? `<ul>${chats}</ul>` : '<p class="code-none">No chats yet.</p>'}
    <h2>Tasks</h2>${tasks ? `<ul>${tasks}</ul>` : '<p class="code-none">No open tasks.</p>'}</div>`;
}

export function mainHead(
  project: CodeProject,
  title: string,
  chat: CodeChat | undefined,
  side: boolean,
): string {
  const items = [
    ...(project.rules.length
      ? [{ label: 'Allowed commands', action: 'code-rules', id: project.id }]
      : []),
    ...(chat ? [{ label: 'Remove this chat', action: 'code-delete', id: chat.id }] : []),
    { label: 'Remove project', action: 'code-remove', id: project.id },
  ];
  return `<button type="button" class="jx-button jx-button--icon jx-button--ghost code-to-column" data-action="code-column" data-id="" aria-label="Chats and tasks">${icon('left')}</button><h2 title="${e(title)}">${e(title)}</h2>${chat ? badge(chat.state, stateNames[chat.state]) : ''}${
    chat
      ? `<button type="button" class="jx-button jx-button--ghost code-side-toggle" data-action="code-pane" data-id="" aria-pressed="${side}" aria-label="Changes and preview" title="Changes and preview">${icon('sidebar')}<span>Changes and preview</span></button>`
      : ''
  }${menu({
    label: '',
    icon: icon('more'),
    attrs: { 'aria-label': 'Options', title: 'Options' },
    items,
  })}`;
}

const changeCount = (count: number) => `${count} ${count === 1 ? 'file' : 'files'} changed`;

function stepsOf(message: CodeMessage, live: boolean, open: ReadonlySet<string>): string {
  const steps = message.steps ?? [];
  const plan = message.plan ?? [];
  const notes = message.notes ?? [];
  if (!steps.length && !plan.length && !notes.length) return '';
  const count = `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`;
  const summary = live && steps.length ? steps.at(-1)! : steps.length ? count : 'Details';
  return `<details class="code-steps" data-fold="${e(message.id)}"${open.has(message.id) ? ' open' : ''}><summary>${icon('right')}<span>${e(summary)}</span></summary>${
    plan.length ? `<ol class="code-plan">${plan.map((s) => `<li>${e(s)}</li>`).join('')}</ol>` : ''
  }${steps.length ? `<ul>${steps.map((s) => `<li>${e(s)}</li>`).join('')}</ul>` : ''}${notes
    .map((note) => `<p>${e(note)}</p>`)
    .join('')}</details>`;
}

function checkOf(message: CodeMessage, open: ReadonlySet<string>): string {
  const { check } = message;
  if (!check) return '';
  const id = message.id + ':check';
  return `<details class="code-steps" data-fold="${e(id)}"${open.has(id) ? ' open' : ''}><summary>${icon('right')}<span>${check.ok ? 'The check passed' : `The check failed with exit code ${check.code}`}, round ${check.round}</span></summary><pre tabindex="0" aria-label="Output of the check">${e(check.output)}</pre></details>`;
}

const filesOf = (message: CodeMessage) =>
  message.files?.length
    ? `<ul class="code-files">${message.files
        .map(
          (file) =>
            `<li><button type="button" data-action="code-attached" data-id="${e(file.id)}">${icon('attach')}<span>${e(file.name)}</span></button></li>`,
        )
        .join('')}</ul>`
    : '';

const time = (at: string) =>
  `<time datetime="${e(at)}">${e(new Date(at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }))}</time>`;

/** The same bubbles as in Conversations. `live` is the message being written. */
function bubble(
  agents: readonly Agent[],
  message: CodeMessage,
  live: string,
  open: ReadonlySet<string>,
  latest: boolean,
): string {
  const names = agents.map((agent) => agent.name);
  const own = message.role === 'user';
  const agent = agents.find((entry) => entry.name === message.agent);
  const author = message.agent || 'Maxelle';
  const tools =
    !live && message.text
      ? `<div class="msg-tools">${time(message.at)}${button({ variant: 'icon', icon: icon('copy'), attrs: { 'data-action': 'code-copy', 'data-id': message.id, 'aria-label': 'Copy message', title: 'Copy' } })}</div>`
      : '';
  return `<article class="msg is-start ${own ? 'is-self' : 'is-agent'}${latest ? ' is-latest' : ''}" data-message="${e(message.id)}">${
    own
      ? '<span class="sr-only">You</span>'
      : `${face(agent ?? ({ name: author, id: '' } as Agent))}<div class="msg-head"><strong>${e(author)}</strong></div>`
  }${own ? '' : stepsOf(message, !!live, open)}${
    live
      ? `<div class="turn-live" data-live="${e(live)}"><p class="live-thought"></p><div class="msg-body"></div><div class="live-files"></div></div>`
      : message.text
        ? `<div class="msg-body">${own ? renderPlain(message.text, names) : renderMarkdown(message.text, message.id, names)}</div>`
        : ''
  }${filesOf(message)}${own ? '' : checkOf(message, open)}${tools}</article>`;
}

function askCard(ask: CodeAsk): string {
  const answers =
    ask.kind === 'stall'
      ? btn('code-answer', 'Stop here', { id: 'no', variant: 'ghost' }) +
        btn('code-answer', 'Go on', { id: 'once', variant: 'primary' })
      : btn('code-answer', 'No', { id: 'no', variant: 'ghost' }) +
        (ask.remember ? btn('code-answer', 'Always for this project', { id: 'project' }) : '') +
        btn('code-answer', 'Allow once', { id: 'once', variant: 'primary' });
  return `<section class="code-ask" aria-labelledby="code-ask-h"><h3 id="code-ask-h">${ask.kind === 'stall' ? 'No progress' : 'May it run this command?'}</h3><p>${e(ask.text)}</p>${
    ask.command ? `<pre tabindex="0" aria-label="Command">${e(ask.command)}</pre>` : ''
  }<div class="code-answers">${answers}</div></section>`;
}

/** The end of a chat: what it asks, why it stopped, what waits to be looked at. */
function ending(chat: CodeChat, agent: string): string {
  if (chat.state === 'running')
    return `<div class="turn-wait" role="status"><img class="speaking-art" src="${e(agentArt(agent))}" alt=""><span class="sr-only">Working…</span></div>`;
  if (chat.ask) return askCard(chat.ask);
  if (chat.state === 'queued') return `<p class="code-changed" role="status">${e(chat.reason)}</p>`;
  const pending = chat.changes.filter((change) => change.state !== 'accepted').length;
  const again =
    chat.state === 'failed' || chat.state === 'interrupted' || chat.state === 'stopped'
      ? 'Go on'
      : chat.state === 'paused'
        ? 'Keep going'
        : '';
  return (
    (pending
      ? btn('code-changes', changeCount(pending), {
          className: 'studio-text code-changed',
          pictogram: 'right',
        })
      : '') +
    (chat.reason
      ? `<div class="reply-error" role="status"><span>${e(chat.reason)}</span>${again ? btn(chat.script ? 'code-again' : 'code-continue', again, { className: 'studio-text' }) : ''}</div>`
      : '')
  );
}

export function thread(
  state: Workspace,
  chat: CodeChat | undefined,
  agent: string,
  open: ReadonlySet<string>,
): string {
  if (!chat)
    return `<div class="room-silence">${face(state.agents.find((a) => a.id === agent))}<h3>What should we do here?</h3><p>Ask about the project or say what to change. Work happens in a copy of it.</p></div>`;
  const busy = chat.state === 'running' || chat.state === 'waiting';
  const writing = busy ? chat.messages.findLastIndex((m) => m.role === 'assistant') : -1;
  return (
    chat.messages
      .map((message, index) =>
        bubble(
          state.agents,
          message,
          index === writing && !message.text ? `${chat.id}:${message.id}` : '',
          open,
          index === chat.messages.length - 1,
        ),
      )
      .join('') + ending(chat, agent)
  );
}

/** What the person has filled in under "Work until done". */
export type GoalDraft = Pick<CodeGoal, 'check' | 'done' | 'rounds' | 'minutes'> & { on: boolean };

function goalPanel(goal: GoalDraft, checks: readonly string[]): string {
  if (!goal.on) return '';
  return `<div class="code-goal" role="group" aria-label="Work until done">
    <p>It works in rounds until this command passes.</p>
    <label><span>Check command</span><input class="jx-input" name="check" maxlength="600" list="code-checks" autocomplete="off" spellcheck="false" placeholder="${e(checks[0] ?? 'npm test')}" value="${e(goal.check)}"></label>
    <datalist id="code-checks">${checks.map((check) => `<option value="${e(check)}"></option>`).join('')}</datalist>
    <label><span>Done when (optional)</span><input class="jx-input" name="done" maxlength="2000" value="${e(goal.done)}"></label>
    <label class="code-limit"><span>Rounds</span><input class="jx-input" type="number" name="rounds" min="1" max="50" value="${goal.rounds}"></label>
    <label class="code-limit"><span>Minutes</span><input class="jx-input" type="number" name="minutes" min="1" max="240" value="${goal.minutes}"></label>
  </div>`;
}

export function composerArea(config: {
  state: Workspace;
  agent: string;
  draft: string;
  busy: boolean;
  tray: string;
  mic: string;
  model: string;
  goal: GoalDraft;
  checks: readonly string[];
}): string {
  const { state, agent, goal } = config;
  const who = `<span class="composer-who">${face(
    state.agents.find((entry) => entry.id === agent),
    true,
  )}${select({
    name: 'codeAgent',
    options: state.agents.map((entry) => ({ value: entry.id, label: entry.name })),
    value: agent,
    attrs: { 'aria-label': 'Agent', title: 'Agent' },
  })}</span><button type="button" class="jx-button jx-button--ghost code-until" data-action="code-goal" data-id="" aria-pressed="${goal.on}">${icon('reload')}<span>Work until done</span></button>`;
  return (
    goalPanel(goal, config.checks) +
    composer({
      id: 'code-compose',
      inputId: 'code-input',
      value: config.draft,
      placeholder: goal.on ? 'What should be done?' : 'Ask or say what to change…',
      maxLength: 12000,
      model: config.model,
      who,
      members: [],
      tray: config.tray,
      mic: config.mic,
      busy: config.busy,
      ...(config.busy ? { stop: 'code-stop' } : {}),
      items: [
        {
          label: 'Attach files',
          icon: icon('attach'),
          action: 'composer-attach',
          id: 'code-compose',
        },
        {
          label: 'Model and context',
          description: config.model,
          icon: icon('activity'),
          action: 'panel-open',
          id: 'code-compose',
        },
      ],
    })
  );
}

export function overview(project: CodeProject): string {
  return `<div class="code-overview"><dl class="code-facts"><dt>Folder</dt><dd>${e(project.path)}</dd>${project.branch ? `<dt>Branch</dt><dd>${e(project.branch)}</dd>` : ''}</dl></div>`;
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

export const chooseBody = (projects: readonly CodeProject[]): string =>
  `<p>Which project is it for?</p><div class="integration-pick">${projects.map((project) => btn('code-offer-in', project.name, { id: project.id })).join('')}</div>`;

/** Work an agent offered in a conversation. Nothing starts without the person. */
export function codeCard(state: Workspace, message: Message, on: boolean): string {
  const { code } = message;
  if (!code || code.state === 'dismissed') return '';
  if (code.state === 'started') return '<p class="recall-done">You set this up in Code.</p>';
  const agent = state.agents.find((entry) => entry.id === message.agentId)?.name ?? 'This agent';
  return `<section class="plan-card" data-state="proposed" aria-label="Code task">
    <p class="recall-ask"><strong>${e(agent)} can work on this in Code</strong>
    <small>${on ? 'You choose the project and send it. Nothing changes in your files until you accept.' : 'Turn on the Code tab in Settings first.'}</small></p>
    <ul><li><span class="plan-icon">${icon('code')}</span><span class="plan-copy"><strong>${e(code.task)}</strong></span></li></ul>
    <div class="plan-foot">${btn('code-offer-no', 'Not now', { id: message.id })}${btn('code-offer', on ? 'Set up' : 'Open Settings', { id: message.id, className: 'primary' })}</div></section>`;
}

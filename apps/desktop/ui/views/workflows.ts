import {
  eventText,
  workflowsOf,
  type Device,
  type Project,
  type Workflow,
  type WorkflowEvent,
  type WorkflowPreset,
  type WorkflowRun,
  type WorkflowStart,
  type Workspace,
} from '@maxelle/core';
import { icon, type IconName } from '@maxelle/design-system';
import { relativeTime } from '../relative-time.js';
import { action as btn, escapeText as e } from '../view-helpers.js';

const startNames: Record<WorkflowStart, string> = {
  issue: 'A new issue is opened',
  label: 'An issue gets a label',
  pull: 'A new pull request is opened',
  failed: 'A run fails on the main branch',
  hand: 'Only when I run it',
};
export const startChoices = (Object.keys(startNames) as WorkflowStart[]).map((id) => ({
  id,
  name: startNames[id],
}));
export const startText = (on: WorkflowStart, label: string): string =>
  on === 'label' && label ? `An issue gets the label “${label}”` : startNames[on];

const stateWords: Record<WorkflowRun['state'], string> = {
  running: 'Working',
  waiting: 'Waits for you',
  done: 'Done',
  failed: 'Did not finish',
  stopped: 'Stopped',
};
const ago = (at: string, now: Date) => {
  const text = relativeTime(at, now);
  return text === 'now' ? 'just now' : text;
};
const here = (device: Device | undefined, own: string | undefined) => !device || device.id === own;

export function runList(runs: readonly WorkflowRun[], now = new Date()): string {
  if (!runs.length) return '';
  return `<div class="workflow-runs"><h3>Last runs</h3><ul class="code-list">${[...runs]
    .reverse()
    .slice(0, 6)
    .map(
      ({ id, event, at, state, note, roomId }) =>
        `<li data-key="run:${e(id)}"><button type="button" class="code-row" data-action="room" data-id="${e(roomId)}"><span class="code-copy"><strong>${e(eventText(event))}</strong><small>${e([stateWords[state], ago(at, now), state === 'failed' ? note : ''].filter(Boolean).join(' · '))}</small></span></button></li>`,
    )
    .join('')}</ul></div>`;
}

/** What a run asks the person. Nothing goes to GitHub before the button in it is clicked. */
export function askCard(
  { id, title }: Workflow,
  run: WorkflowRun,
  project: Project | undefined,
  { device, busy }: { device: string | undefined; busy: boolean },
): string {
  if (!run.asks) return '';
  const { asks, event, on, note } = run;
  const comment = asks.kind === 'comment';
  const key = `${id}:${run.id}`;
  const item =
    project && (event.kind === 'issue' || event.kind === 'pull')
      ? btn('project-item', `See #${event.number}`, {
          id: `${event.kind}:${project.id}.${event.number}`,
          className: 'text-button',
        })
      : '';
  const foot = here(on, device)
    ? `<button type="submit" class="jx-button jx-button--primary"${busy ? ' disabled aria-busy="true"' : ''}>${comment ? 'Post comment' : 'Go on'}</button>${btn('workflow-no', comment ? 'Do not post' : 'Stop here', { id: key, disabled: busy })}${item}`
    : `<span class="muted">${e(on!.name)} can go on with it.</span>${item}`;
  const box = `ask-${e(run.id)}`;
  return (
    `<form id="workflow-answer" class="plan-card workflow-ask" data-id="${e(key)}" data-key="ask:${e(key)}" data-drafts aria-label="${e(`${title}: ${eventText(event)}`)}">` +
    `<p class="workflow-from">${icon('branch')}<span>${e(title)}</span><small>${e(eventText(event))}</small></p>` +
    (comment
      ? `<label class="workflow-label" for="${box}">Comment for ${e(project?.repo ?? 'GitHub')} #${event.number}</label><textarea id="${box}" name="text" rows="6" maxlength="20000"${here(on, device) ? '' : ' readonly'}>${e(asks.text)}</textarea>${project?.unsigned ? '' : '<p class="workflow-sign">Ends with “Written with an agent in Maxelle.”</p>'}`
      : `<p class="workflow-question">${e(asks.text)}</p>`) +
    (note ? `<p class="code-problem" role="alert">${e(note)}</p>` : '') +
    `<div class="workflow-foot">${foot}</div></form>`
  );
}

export function workflowSection(
  state: Workspace,
  project: Project,
  { device, busy }: { device: string | undefined; busy: ReadonlySet<string> },
  now = new Date(),
): { asks: string; list: string } {
  const items = workflowsOf(state, project.id);
  const asks = items
    .flatMap((item) => item.runs.map((run) => ({ item, run })))
    .filter(({ run }) => run.asks)
    .sort((a, b) => a.run.at.localeCompare(b.run.at))
    .map(({ item, run }) => askCard(item, run, project, { device, busy: busy.has(run.id) }));
  const rows = items.map((item) => {
    const last = item.runs.at(-1);
    const about = [
      startText(item.on, item.label),
      last ? `${stateWords[last.state]} ${ago(last.at, now)}` : '',
      last?.state === 'failed' ? last.note : '',
      item.enabled && !here(item.runsOn, device) ? `on ${item.runsOn!.name}` : '',
    ];
    const mark = item.on === 'hand' ? '' : item.enabled ? 'On' : 'Off';
    return `<li data-key="workflow:${e(item.id)}"><button type="button" class="code-row" data-action="workflow-open" data-id="${e(item.id)}"><span class="code-copy"><strong>${e(item.title)}${mark ? ` <span class="code-label"${item.enabled ? ' data-on' : ''}>${mark}</span>` : ''}</strong><small>${e(about.filter(Boolean).join(' · '))}</small></span></button></li>`;
  });
  return {
    asks: asks.length
      ? `<section aria-labelledby="code-asks"><h2 id="code-asks">Waits for you</h2><div class="workflow-asks">${asks.join('')}</div></section>`
      : '',
    list: `<section aria-labelledby="code-workflows"><div class="code-title"><h2 id="code-workflows">Workflows</h2>${btn('workflow-new', 'New workflow', { id: project.id, className: 'text-button' })}</div>${
      rows.length
        ? `<ul class="code-list">${rows.join('')}</ul>`
        : '<p class="empty">Work that begins by itself, such as an answer prepared for every new issue. You approve what goes out.</p>'
    }</section>`,
  };
}

const presets: [WorkflowPreset, IconName, string, string][] = [
  ['answer', 'chats', 'Answer new issues', 'An answer is written for each one and waits for you'],
  ['build', 'code', 'Build what I label', 'An agent does the issue on a branch of its own'],
  ['review', 'open', 'Read new pull requests', 'Remarks are prepared and wait for you'],
  ['repair', 'refresh', 'Repair failed tests', 'When a run on the main branch fails'],
  ['empty', 'plus', 'Start empty', 'Put your own blocks together'],
];
export const presetDialog = (projectId: string): string =>
  `<ul class="code-list workflow-presets">${presets
    .map(
      ([id, mark, title, about]) =>
        `<li><button type="button" class="code-row" data-action="workflow-add" data-id="${id}:${e(projectId)}"><span class="code-glyph" aria-hidden="true">${icon(mark)}</span><span class="code-copy"><strong>${title}</strong><small>${about}</small></span></button></li>`,
    )
    .join('')}</ul>`;

export const tryDialog = (id: string, events: readonly WorkflowEvent[]): string =>
  events.length
    ? `<p class="small muted">Pick what it should run on now. It counts as started by you.</p><ul class="code-list code-repos">${events
        .slice(0, 30)
        .map(
          (event) =>
            `<li><button type="button" class="code-row" data-action="workflow-try" data-id="${e(`${id}:${event.key}`)}"><span class="code-copy"><strong>${e(eventText(event))}</strong></span></button></li>`,
        )
        .join('')}</ul>`
    : '<p class="empty">There is nothing in this project now to try it on.</p>';

/** Before the code of a project goes to somebody it did not go to yet. */
export const agreeDialog = (names: readonly string[], key: string): string =>
  `<p>The agents of this workflow read the files of the project, and parts of them go to ${e(names.join(' and '))} each time it runs.</p><div class="actions">${btn('close', 'Cancel')}${btn('workflow-agree', 'Agree', { id: key, className: 'primary' })}</div>`;

export const dropDialog = ({ id, title }: Workflow): string =>
  `<p>“${e(title)}” is deleted on all your devices. Its conversations stay in the project.</p><div class="actions">${btn('close', 'Cancel')}${btn('workflow-drop', 'Delete', { id, className: 'primary' })}</div>`;

export const splitKey = (key: string): [string, string] => {
  const at = key.indexOf(':');
  return [key.slice(0, at), key.slice(at + 1)];
};

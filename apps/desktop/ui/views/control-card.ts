import {
  controlNames,
  duration,
  modelStaysHere,
  type MessageWork,
  type Message,
  type Workspace,
} from '@maxelle/core';
import { icon } from '@maxelle/design-system';
import type { LiveControl } from '../control.js';
import { lastThought } from '../growing-reply.js';
import { renderMarkdown } from '../markdown.js';
import { action as btn, escapeText as e } from '../view-helpers.js';

const provider = (state: Workspace, agentId: string) =>
  modelStaysHere(state, agentId) ? '' : ' What it sees there goes to your model provider.';

/** A task the agent proposes. It starts only after a click. */
export function controlCard(state: Workspace, message: Message): string {
  const { control } = message;
  if (!control) return '';
  if (control.state !== 'asked')
    return control.state === 'allowed'
      ? ''
      : '<p class="recall-done">You decided not to start this.</p>';
  const agent = state.agents.find((entry) => entry.id === message.agentId)?.name ?? 'This agent';
  return `<section class="plan-card" data-state="proposed" aria-label="Task to start">
    <p class="recall-ask"><strong>${e(agent)} wants to use ${controlNames[control.target]}</strong>
    <small>You can watch and stop it at any time. It asks before it buys, sends or deletes.${provider(state, message.agentId)}</small></p>
    <ul><li><span class="plan-icon">${icon(control.target)}</span><span class="plan-copy"><strong>${e(control.task)}</strong></span></li></ul>
    <div class="plan-foot">${btn('control-decline', 'Not now', { id: message.id })}${btn('control-start', 'Start', { id: message.id, className: 'primary' })}</div></section>`;
}

const shownSteps = 4;
/** What the running task is doing now. */
export function liveControl(agent: string, live: LiveControl): string {
  const { ask, work } = live.status;
  const recent = work.slice(-shownSteps);
  const head = ask
    ? ask.kind === 'hand-over'
      ? 'Your turn'
      : 'May I?'
    : `${agent} is using ${controlNames[live.target]}`;
  const list = recent
    .map(({ kind, text }, index) => {
      const now = !ask && index === recent.length - 1;
      return `<li data-kind="${kind}"${now ? ' data-now' : ''}><i aria-hidden="true"></i><span>${e(kind === 'thought' ? lastThought(text) : text)}</span></li>`;
    })
    .join('');
  const answers = ask
    ? btn('control-answer', ask.kind === 'hand-over' ? 'I can’t' : 'Don’t', { id: 'decline' }) +
      (live.target === 'cloud' && ask.kind === 'hand-over'
        ? btn('control-answer', 'Sign in yourself', { id: 'take', className: 'primary' })
        : btn('control-answer', ask.kind === 'hand-over' ? 'Done, go on' : 'Allow', {
            id: 'allow',
            className: 'primary',
          }))
    : '';
  return (
    `<section class="control-live" data-key="control-live" aria-label="Running task"${ask ? ' data-asks' : ''}>` +
    `<div class="control-head"><span class="control-mark">${icon(live.target)}</span><strong>${e(head)}</strong>` +
    btn('control-answer', 'Stop', { id: 'stop' }) +
    '</div>' +
    (ask
      ? `<p class="control-ask" role="alert">${e(ask.text)}</p><div class="control-answers">${answers}</div>`
      : `<ol>${list || '<li data-now><i aria-hidden="true"></i><span>Thinking</span></li>'}</ol>`) +
    '</section>'
  );
}

/** How a reply came to be: closed until someone wants to know. */
export function workStrip(work: MessageWork | undefined, id: string): string {
  if (!work) return '';
  const { seconds, items, target } = work;
  const steps = items.filter((item) => item.kind === 'step').length;
  const label = target
    ? `Used ${controlNames[target]} for ${duration(seconds)}, ${steps} ${steps === 1 ? 'step' : 'steps'}`
    : `Thought for ${duration(seconds)}`;
  const rows = items
    .map(
      ({ kind, text }, index) =>
        `<li data-kind="${kind}">${kind === 'thought' ? `<div class="msg-body">${renderMarkdown(text, `${id}-work-${index}`)}</div>` : `<span>${e(text)}</span>`}</li>`,
    )
    .join('');
  return `<details class="turn-step turn-work"><summary>${icon(target ?? 'activity')}<span>${e(label)}</span>${icon('right')}</summary><ol tabindex="0" aria-label="${e(label)}">${rows}</ol></details>`;
}

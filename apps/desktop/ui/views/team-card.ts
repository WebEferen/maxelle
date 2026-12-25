import type { Agent, Room, TeamPart, Workspace } from '@maxelle/core';
import { icon } from '@maxelle/design-system';
import { action as btn, agentArt, escapeText as e } from '../view-helpers.js';

const said = { todo: 'Next', doing: 'Now', done: 'Done' };

const nameOf = (agents: readonly Agent[], id: string) =>
  agents.find((agent) => agent.id === id)?.name ?? 'Agent';

function row(agents: readonly Agent[], { agentId, text, state }: TeamPart): string {
  const name = nameOf(agents, agentId);
  return `<li data-state="${state}"><img src="${e(agentArt(agentId))}" alt=""><span><span class="sr-only">${said[state]}: </span><strong>${e(name)}</strong> ${e(text)}</span>${state === 'done' ? icon('check') : ''}</li>`;
}

/** Who does what while several agents work together. Finished work is one line until it is opened. */
export function teamCard(s: Workspace, { team, agentIds }: Room, open: boolean): string {
  if (!team) return '';
  const { state, parts, replies, limit, lead, note } = team;
  const done = parts.filter((part) => part.state === 'done');
  const left = parts.filter((part) => part.state !== 'done');
  const now = left.find((part) => part.state === 'doing');
  const head = nameOf(s.agents, lead);
  if (state === 'done' && !done.length) return '';
  const joining = [...new Set(left.map((part) => part.agentId))].filter(
    (id) => !agentIds.includes(id),
  );
  const title = {
    asked: 'Start the team?',
    working: now
      ? `${nameOf(s.agents, now.agentId)} is working`
      : `${head} is ${done.length ? 'checking the work' : 'leading'}`,
    paused: 'The team is paused',
    done: `The team did ${done.length} ${done.length === 1 ? 'part' : 'parts'}`,
  }[state];
  const over = state === 'done';
  // Long work keeps its last finished parts in sight, not all of them.
  const shown = over ? (open ? done : []) : [...done.slice(-3), ...left];
  const hidden = over ? 0 : done.length - Math.min(3, done.length);
  return (
    `<section class="team-run" data-state="${state}" data-key="team-run" aria-label="Team work"><div class="team-run-head">` +
    (over
      ? `<button type="button" class="chat-list-title" data-action="teamrun-open" data-id="" aria-expanded="${open}">${icon('check')}<span>${e(title)}</span>${icon('right')}</button>`
      : `<p class="chat-list-title">${icon('team')}<span>${e(title)}</span></p><span class="team-run-count">${state === 'asked' ? '' : `${replies} of ${limit} messages`}</span>`) +
    '</div>' +
    (state === 'asked'
      ? `<p class="team-run-note">${e(joining.map((id) => nameOf(s.agents, id)).join(' and '))} would read this conversation with a model of another company.</p>`
      : note && state === 'paused'
        ? `<p class="team-run-note">${e(note)}</p>`
        : '') +
    (hidden ? `<p class="team-run-note">${hidden} earlier parts are done.</p>` : '') +
    (shown.length ? `<ol>${shown.map((part) => row(s.agents, part)).join('')}</ol>` : '') +
    (over
      ? ''
      : '<div class="team-run-actions">' +
        (state === 'working'
          ? btn('teamrun-stop', 'Pause', { aria: 'Pause the team' })
          : btn('teamrun-go', state === 'asked' ? 'Start' : 'Go on', {
              variant: 'primary',
              aria: state === 'asked' ? 'Start the team' : 'Let the team go on',
            }) +
            btn('teamrun-end', state === 'asked' ? 'Not now' : 'Finish here', {
              aria: state === 'asked' ? 'Do not start the team' : 'End the work of the team',
            })) +
        '</div>') +
    '</section>'
  );
}

import { namesOf, type Agent, type Room, type TeamPart, type Workspace } from '@maxelle/core';
import { icon } from '@maxelle/design-system';
import { action as btn, agentFace, escapeText as e } from '../view-helpers.js';

const said = { todo: 'Next', doing: 'Now', done: 'Done' };

const nameOf = (agents: readonly Agent[], id: string) =>
  agents.find((agent) => agent.id === id)?.name ?? 'Agent';

const art = (id: string) => `<img src="${e(agentFace(id))}" alt="">`;

function row(agents: readonly Agent[], { agentId, text, state, from }: TeamPart): string {
  const name = nameOf(agents, agentId);
  const asks = from && from !== agentId ? ` for ${e(nameOf(agents, from))}:` : '';
  return `<li data-state="${state}">${art(agentId)}<span><span class="sr-only">${said[state]}: </span><strong>${e(name)}</strong>${asks} ${e(text)}</span>${state === 'done' ? icon('check') : ''}</li>`;
}

/** Who does what while several agents work together: one line above the message field. */
export function teamCard(s: Workspace, { team, agentIds }: Room, open: boolean): string {
  if (!team) return '';
  const { state, parts, lead, note } = team;
  const name = (id: string) => nameOf(s.agents, id);
  const done = parts.filter((part) => part.state === 'done');
  const left = parts.filter((part) => part.state !== 'done');
  const now = left.filter((part) => part.state === 'doing');
  if (state === 'done' && !done.length) return '';
  const toggle = `type="button" data-action="teamrun-open" data-id="" aria-expanded="${open}"`;
  const list = (shown: readonly TeamPart[]) =>
    open && shown.length ? `<ol>${shown.map((part) => row(s.agents, part)).join('')}</ol>` : '';
  const begin = `<section class="team-run" data-state="${state}" data-key="team-run" aria-label="Team work">`;
  if (state === 'done')
    return `${begin}<button class="chat-list-title" ${toggle}>${icon('check')}<span>The team did ${done.length} ${done.length === 1 ? 'part' : 'parts'}</span>${icon('right')}</button>${list(done)}</section>`;
  const joining = [...new Set(left.map((part) => part.agentId))].filter(
    (id) => !agentIds.includes(id),
  );
  const title = {
    asked: 'Start the team?',
    working: now.length
      ? `${namesOf(now.map((part) => name(part.agentId)))} ${now.length > 1 ? 'are' : 'is'} working`
      : `${name(lead)} is ${done.length ? 'checking the work' : 'leading'}`,
    paused: 'The team is paused',
  }[state];
  const about =
    state === 'asked'
      ? `${namesOf(joining.map(name))} would read this conversation with a model of another company.`
      : state === 'paused'
        ? (note ?? '')
        : '';
  const faces = state === 'asked' ? joining : now.length ? now.map((part) => part.agentId) : [lead];
  // With several at work their parts take turns in the one line.
  const lines = now.length
    ? `<span class="team-now" data-count="${now.length}" aria-hidden="true">${now.map((part, index) => `<span style="--i:${index}"><strong>${e(name(part.agentId))}</strong> ${e(part.text)}</span>`).join('')}</span><span class="sr-only">${e(title)}</span>`
    : `<span class="team-now"><span><strong>${e(title)}</strong></span></span>`;
  return (
    `${begin}<div class="team-bar"><button class="team-bar-open" ${toggle}><span class="team-faces">${faces.map(art).join('')}</span>${lines}${icon('right')}</button>` +
    '<div class="team-run-actions">' +
    (state === 'working'
      ? btn('teamrun-stop', 'Pause', { aria: 'Pause the team' })
      : btn('teamrun-end', state === 'asked' ? 'Not now' : 'Finish here', {
          aria: state === 'asked' ? 'Do not start the team' : 'End the work of the team',
        }) +
        btn('teamrun-go', state === 'asked' ? 'Start' : 'Go on', {
          variant: 'primary',
          aria: state === 'asked' ? 'Start the team' : 'Let the team go on',
        })) +
    '</div></div>' +
    (about ? `<p class="team-run-note">${e(about)}</p>` : '') +
    list([...done, ...left]) +
    '</section>'
  );
}

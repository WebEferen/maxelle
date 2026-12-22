import { modelStaysHere, type Message, type Workspace } from '@maxelle/core';
import { icon } from '@maxelle/design-system';
import { action as btn, escapeText as e, prettyDate } from '../view-helpers.js';

/** Consent for reading other conversations. It covers one reply. */
export function recallCard(state: Workspace, message: Message): string {
  const { recall } = message;
  if (!recall) return '';
  const rooms = recall.roomIds.flatMap((id) => state.rooms.filter((room) => room.id === id));
  if (recall.state !== 'asked') {
    const done =
      recall.state === 'allowed'
        ? 'Read with your permission: ' + rooms.map((room) => room.title).join(', ')
        : 'Other conversations stayed private.';
    return `<p class="recall-done">${e(done)}</p>`;
  }
  if (!rooms.length) return '<p class="recall-done">No other conversation matches.</p>';
  const agent = state.agents.find((entry) => entry.id === message.agentId)?.name ?? 'This agent';
  const provider = modelStaysHere(state, message.agentId)
    ? ''
    : ' Excerpts go to your model provider.';
  const rows = rooms
    .map((room) => {
      const last = room.messages.at(-1)?.createdAt ?? room.createdAt;
      return `<li><span class="plan-icon">${icon('chats')}</span><span class="plan-copy">
        <strong>${e(room.title)}</strong><small>${e(prettyDate(last.slice(0, 10), { month: 'short', day: 'numeric' }))}</small></span></li>`;
    })
    .join('');
  return `<section class="plan-card" data-state="proposed" aria-label="Permission to read other conversations">
    <p class="recall-ask"><strong>${e(agent)} wants to read ${rooms.length === 1 ? 'this conversation' : 'these conversations'}</strong>
    <small>For this answer only.${e(provider)}</small></p><ul>${rows}</ul>
    <div class="plan-foot">${btn('recall-decline', 'Not now', { id: message.id })}${btn('recall-allow', 'Allow once', { id: message.id, className: 'primary' })}</div></section>`;
}

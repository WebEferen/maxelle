import {
  assistantOf,
  modelStaysHere,
  type LearnedItem,
  type Message,
  type Workspace,
} from '@maxelle/core';
import { icon } from '@maxelle/design-system';
import { action as btn, escapeText as e } from '../view-helpers.js';

function audience(state: Workspace, item: LearnedItem, agentId: string): string {
  if (item.scope === 'global') return 'For every agent';
  if (item.scope === 'agent')
    return 'For ' + (state.agents.find((agent) => agent.id === agentId)?.name ?? 'this agent');
  return item.scope === 'group' ? 'For this group' : 'For this conversation';
}

/** What an agent learned in this turn, with a way back. */
export function memoryCard(state: Workspace, message: Message): string {
  const { memory } = message;
  if (!memory?.items.length || memory.state === 'undone') return '';
  const { memory: notes, consents } = assistantOf(state);
  const saved = memory.state === 'saved';
  if (saved && !memory.refs.some(({ id }) => notes.some((note) => note.id === id))) return '';
  const rows = memory.items
    .map(
      (item) =>
        `<li>${icon('activity')}<span><strong>${e(item.text)}</strong><small>${e(audience(state, item, message.agentId))}</small></span></li>`,
    )
    .join('');
  const unseen = saved && !modelStaysHere(state, message.agentId) && !consents.cloudMemory;
  return (
    `<section class="learned" aria-label="${saved ? 'Remembered' : 'Remember this?'}"><p>${saved ? 'Remembered' : 'Remember this?'}</p><ul>${rows}</ul>` +
    (unseen
      ? '<p class="learned-note">Your agents cannot use notes yet, because they would be sent to your model provider.</p>'
      : '') +
    '<div>' +
    (unseen ? btn('memory-share', 'Let agents use notes', { id: message.id }) : '') +
    (saved
      ? btn('memory-undo', 'Undo', { id: message.id, className: 'text-button' })
      : btn('memory-accept', 'Remember', { id: message.id, className: 'primary' }) +
        btn('memory-undo', 'No', { id: message.id, className: 'text-button' })) +
    '</div></section>'
  );
}

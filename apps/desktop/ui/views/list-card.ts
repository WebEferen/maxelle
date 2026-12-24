import type { ChecklistItem, Room } from '@maxelle/core';
import { button, icon } from '@maxelle/design-system';
import { action as btn, escapeText as e } from '../view-helpers.js';

const said = { todo: 'To do', doing: 'Now', done: 'Done' };

function row({ id, text, state }: ChecklistItem): string {
  return `<li data-state="${state}"><i aria-hidden="true">${state === 'done' ? icon('check') : ''}</i><span><span class="sr-only">${said[state]}: </span>${e(text)}</span>${button(
    {
      variant: 'icon',
      icon: icon('tasks'),
      attrs: {
        'data-action': 'list-task',
        'data-id': String(id),
        'aria-label': 'Add to your Tasks: ' + text,
        title: 'Add to your Tasks',
      },
    },
  )}</li>`;
}

/** The one card of the list of a chat. A finished list is one line until it is opened. */
export function listCard({ list }: Room, open: boolean): string {
  if (!list?.length) return '';
  const done = list.filter(({ state }) => state === 'done').length;
  const over = done === list.length;
  const title = over
    ? `${done} ${done === 1 ? 'step' : 'steps'} done`
    : `${done} of ${list.length} done`;
  const shown = !over || open;
  return (
    `<section class="chat-list" data-key="chat-list" aria-label="Task list"><div class="chat-list-head">` +
    (over
      ? `<button type="button" class="chat-list-title" data-action="list-open" data-id="" aria-expanded="${open}">${icon('check')}<span>${title}</span>${icon('right')}</button>`
      : `<p class="chat-list-title">${icon('tasks')}<span>${title}</span></p>`) +
    btn('list-clear', 'Clear', { id: '', aria: 'Clear the task list' }) +
    '</div>' +
    (shown ? `<ol>${list.map(row).join('')}</ol>` : '') +
    '</section>'
  );
}

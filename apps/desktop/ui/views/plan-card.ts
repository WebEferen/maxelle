import type { Message, PlanItem, Workspace } from '@maxelle/core';
import { icon } from '@maxelle/design-system';
import { action as btn, dateKey, escapeText as e, prettyDate } from '../view-helpers.js';

function when(item: PlanItem): string {
  if (!item.date) return 'No date';
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const day =
    item.date === dateKey()
      ? 'Today'
      : item.date === dateKey(tomorrow)
        ? 'Tomorrow'
        : prettyDate(item.date, { weekday: 'short', month: 'short', day: 'numeric' });
  return [day, item.time && item.end ? `${item.time} to ${item.end}` : item.time]
    .filter(Boolean)
    .join(', ');
}

/** What an agent put on the list, right under the reply that did it. */
export function planCard(state: Workspace, message: Message): string {
  const { plan } = message;
  if (!plan?.items.length || plan.state === 'undone') return '';
  const exists = plan.refs.some(({ kind, id }) =>
    (kind === 'task' ? state.tasks : state.events).some((record) => record.id === id),
  );
  if (plan.state === 'added' && !exists) return '';
  const rows = plan.items
    .map(
      (item) =>
        `<li><span class="plan-icon">${icon(item.kind === 'task' ? 'tasks' : 'calendar')}</span>
        <span class="plan-copy"><strong>${e(item.title)}</strong><small>${e(when(item))}</small></span></li>`,
    )
    .join('');
  const [label, control] =
    plan.state === 'added'
      ? ['Added', btn('plan-undo', 'Undo', { id: message.id })]
      : [
          message.steps?.length
            ? 'Add this? It is based on data from a connected service.'
            : 'Add this?',
          btn('plan-accept', 'Add', { id: message.id, className: 'primary' }),
        ];
  return `<section class="plan-card" data-state="${plan.state}" aria-label="Tasks and events from this reply">
    <ul>${rows}</ul><div class="plan-foot"><span>${label}</span>${control}</div></section>`;
}

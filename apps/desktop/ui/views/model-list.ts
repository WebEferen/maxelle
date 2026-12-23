import type { ModelChoice } from '@maxelle/core';
import { button, escapeText as e, field, input, select } from '@maxelle/design-system';
import type { ModelList } from '../accounts.js';

export interface ModelGroup {
  provider: string;
  name: string;
  list: ModelList | undefined;
}

/** Above this many, finding a model by reading gets slow. */
const searchFrom = 8;

/** The name alone, for places with one line. Claude calls its default only "Default". */
export function shortName({ name, description }: { name: string; description: string }): string {
  const plain = name.replace(/\s*\(recommended\)$/i, '');
  if (plain !== 'Default') return plain;
  const [lead = ''] = description.split(' · ');
  return /\d/.test(lead) && lead.length <= 24 ? `Default (${lead})` : plain;
}

const option = (id: string, name: string, about: string, on: boolean) =>
  `<button type="button" class="model-option" data-action="panel-pick" data-id="${e(id)}" aria-pressed="${on}"><span>${e(name)}</span>${about ? `<small>${e(about)}</small>` : ''}</button>`;

function options({ provider, list }: ModelGroup, current: ModelChoice | undefined): string {
  if (!list || list.state === 'loading') return '<p class="hint" role="status">Loading models…</p>';
  const retry = button({
    label: 'Retry',
    variant: 'ghost',
    attrs: { 'data-action': 'panel-retry', 'data-id': provider },
  });
  if (list.state === 'failed')
    return `<p class="hint" role="alert">Could not load models: ${e(list.error)}</p>${retry}`;
  const chosen = current?.provider === provider ? current.model : '';
  const typed =
    chosen && !list.models.some(({ id }) => id === chosen)
      ? option(provider + '|' + chosen, chosen, '', true)
      : '';
  return (
    typed +
      list.models
        .map(({ id, name, description }) =>
          option(provider + '|' + id, name, description, id === chosen),
        )
        .join('') || `<p class="hint">No models yet.</p>${retry}`
  );
}

/**
 * Every model of every provider that is ready, in one list. `same` is the line of the default,
 * given where a choice may follow it.
 */
export function modelList(
  groups: readonly ModelGroup[],
  current: ModelChoice | undefined,
  same = '',
): string {
  const count = groups.reduce(
    (sum, { list }) => sum + (list?.state === 'ready' ? list.models.length : 0),
    0,
  );
  return (
    '<div class="model-list">' +
    (count > searchFrom
      ? '<input type="search" id="model-search" aria-label="Search models" placeholder="Search models" autocomplete="off">'
      : '') +
    '<div class="model-options">' +
    (same ? option('', 'Same as Settings', same, !current) : '') +
    groups
      .map(
        (group) =>
          `<div class="model-group" role="group" aria-labelledby="models-${e(group.provider)}"><p id="models-${e(group.provider)}">${e(group.name)}</p>${options(group, current)}</div>`,
      )
      .join('') +
    '<p class="hint model-none" role="status" hidden>No model matches.</p></div>' +
    '<details class="model-other"><summary id="model-other-toggle">Enter another model</summary><div>' +
    field(
      'Provider',
      select({
        options: groups.map(({ provider, name }) => ({ value: provider, label: name })),
        value: current?.provider ?? groups[0]?.provider ?? '',
        attrs: { id: 'model-other-provider' },
      }),
    ) +
    field('Model name', input({ attrs: { id: 'model-other-name', maxlength: 100 } })) +
    button({ label: 'Use this model', attrs: { 'data-action': 'panel-use' } }) +
    '</div></details></div>'
  );
}

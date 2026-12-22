import type { RoutineSource } from '@maxelle/emotion';
import { escapeText as e } from '@maxelle/design-system';

export const learnableSources = [
  ['calendar', 'Event titles and times show which meetings repeat.'],
  ['tasks', 'Task titles and when you finish them show how you prepare.'],
  ['threads', 'When you write in a conversation, and its name, count as preparation.'],
  ['connectors', 'Tasks created by a connected service count as context.'],
] as const satisfies readonly (readonly [RoutineSource, string])[];

/** A native checkbox shown as a switch, with its consequence spelled out. */
export function switchRow(
  key: string,
  title: string,
  consequence: string,
  checked: boolean,
  disabled = false,
): string {
  const id = 'switch-' + key.replace(/\W/g, '-');
  return (
    `<label class="set-row set-switch"><span class="set-copy"><span class="set-title" id="${id}-t">${e(title)}</span><span class="set-hint" id="${id}-h">${e(consequence)}</span></span>` +
    `<input type="checkbox" role="switch" class="jx-toggle__control" id="${id}" data-assist="${e(key)}" aria-labelledby="${id}-t" aria-describedby="${id}-h"${checked ? ' checked' : ''}${disabled ? ' disabled' : ''}><span class="jx-toggle__track" aria-hidden="true"></span></label>`
  );
}
export const usesKey = (provider: string) => provider === 'openai' || provider === 'codex-sdk';

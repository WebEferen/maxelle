import { escapeText as e, field, icon, input } from '@maxelle/design-system';
import type { KeyProvider } from '../../bridge/platform.js';
import { accountPhase, isAccountProvider } from '../accounts.js';
import { nameOf } from '../model-line.js';
import { act, plural } from './activity.js';
import { reachedLine } from './limits.js';
import { shortName } from './model-list.js';
import {
  offeredIds,
  providerIds,
  providerNames,
  providerPayers,
  savedKey,
  sharing,
  takesKey,
  type ChooserState,
} from './models.js';

export interface Choice {
  provider: string;
  model: string;
}

const listed = (id: string, state: ChooserState) => {
  const list = state.models.get(id);
  return list?.state === 'ready' ? list.models : [];
};

export function connected(id: string, state: ChooserState): boolean {
  if (isAccountProvider(id)) return state.statuses?.[id].state === 'signed-in';
  if (takesKey(id)) return savedKey(id, state);
  if (id === 'maxelle') return !!state.maxelle;
  return listed(id, state).length > 0;
}

/** Whether the default can answer. A provider that is not in the list looks after itself. */
export function defaultReady(saved: Choice, state: ChooserState): boolean {
  if (!providerIds.includes(saved.provider)) return true;
  if (!connected(saved.provider, state)) return false;
  return (
    saved.provider !== 'ollama' ||
    listed('ollama', state).some(({ id }) => id === saved.model || id === saved.model + ':latest')
  );
}

/** A sign-in or a look for local models that was asked for and has not succeeded. */
function pending(id: string, state: ChooserState): boolean {
  if (isAccountProvider(id)) {
    const phase = accountPhase(state.statuses?.[id]);
    return phase === 'waiting' || phase === 'failed';
  }
  return id === 'ollama' && !!state.localAsked && !connected(id, state);
}

const who = (id: string) => providerNames[id] ?? id;

function parts(id: string, state: ChooserState): { line: string; action?: string; alert?: string } {
  const offer = e(providerPayers[id] ?? '');
  if (!state.native) return { line: offer };
  if (isAccountProvider(id)) {
    const status = state.statuses?.[id];
    switch (accountPhase(status)) {
      case 'signed-in':
        return {
          line:
            (id === 'codex-sdk' && reachedLine(state.limits)) || e(status?.label || 'Signed in'),
          action: act('account-logout', 'Sign out', {
            id,
            variant: 'ghost',
            aria: 'Sign out of ' + who(id),
          }),
        };
      case 'waiting':
        return {
          line: '<span class="acct-wait"><i aria-hidden="true"></i>Finish signing in in your browser</span>',
          action: act('account-cancel', 'Cancel', {
            id,
            variant: 'ghost',
            aria: 'Cancel signing in to ' + who(id),
          }),
        };
      case 'failed':
        return {
          line: offer,
          alert: status?.error ?? '',
          action: act('account-login', 'Try again', { id, aria: 'Try again with ' + who(id) }),
        };
      default:
        return {
          line: offer,
          action: act('account-login', 'Sign in', { id, aria: 'Sign in to ' + who(id) }),
        };
    }
  }
  if (takesKey(id))
    return connected(id, state)
      ? {
          line: 'API key saved',
          action: act('forget-key', 'Remove key', {
            id,
            variant: 'ghost',
            aria: 'Remove key: ' + who(id),
          }),
        }
      : {
          line: offer,
          action: act('provider-key', 'Add key', { id, aria: 'Add key: ' + who(id) }),
        };
  if (id === 'maxelle') return { line: offer };
  if (connected(id, state)) return { line: plural(listed(id, state).length, 'model') };
  if (!state.localAsked)
    return {
      line: offer,
      action: act('provider-local', 'Set up', { id, aria: 'Set up a model on this computer' }),
    };
  const list = state.models.get(id);
  if (!list || list.state === 'loading') return { line: 'Looking for models…' };
  return {
    line: e(sharing[id] ?? ''),
    alert:
      list.state === 'failed'
        ? 'Could not load models: ' + list.error
        : 'No models are downloaded yet.',
    action: act('models-retry', 'Retry', { id }),
  };
}

function row(id: string, state: ChooserState): string {
  const { line, action = '', alert } = parts(id, state);
  return (
    `<li class="set-row" data-provider="${e(id)}" data-key="provider:${e(id)}">` +
    `<span class="set-copy"><span class="set-title">${e(who(id))}</span><span class="set-hint">${line}</span>` +
    (alert ? `<span class="row-alert" role="alert">${e(alert)}</span>` : '') +
    `</span>${action}</li>`
  );
}

const rows = (label: string, ids: readonly string[], state: ChooserState, className = '') =>
  `<ul class="set-panel row-list${className}" aria-label="${label}">${ids.map((id) => row(id, state)).join('')}</ul>`;

/** What can still be connected, one line about who pays for each. */
export const addList = (state: ChooserState): string =>
  (state.native ? '' : '<p class="set-hint">Signing in and keys need the desktop app.</p>') +
  rows(
    'Providers to add',
    offeredIds(state).filter((id) => !connected(id, state)),
    state,
  );

/** Where a key is made. */
export const keyPages: Record<KeyProvider, string> = {
  openai: 'https://platform.openai.com/api-keys',
  gemini: 'https://aistudio.google.com/apikey',
};

export const keyForm = (provider: KeyProvider): string =>
  `<form class="set-form" id="key-form" data-key="key:${provider}"><input type="hidden" name="provider" value="${provider}">` +
  `<p class="set-hint">Get a key opens ${provider === 'gemini' ? 'Google AI Studio' : 'the OpenAI platform'}. Copy the key there and paste it here. It is kept in your system credential store, never in the workspace.</p>` +
  field(
    'API key',
    input({
      type: 'password',
      name: 'key',
      attrs: { maxlength: 512, autocomplete: 'off', required: true },
    }),
  ) +
  '<div class="set-save">' +
  act('provider-page', 'Get a key', { id: provider, variant: 'ghost' }) +
  '<button type="submit" class="jx-button jx-button--primary act">Save key</button></div></form>';

function defaultRow(saved: Choice, state: ChooserState): string {
  const ready = defaultReady(saved, state);
  const model = listed(saved.provider, state).find(({ id }) => id === saved.model);
  const current = `${nameOf(saved.provider)} · ${model ? shortName(model) : saved.model}`;
  const missing =
    saved.provider === 'maxelle'
      ? 'Maxelle models are not available to this account now. Choose another model.'
      : connected(saved.provider, state)
        ? `${saved.model} is not downloaded on this computer. Choose another model.`
        : `${who(saved.provider)} is not connected. Choose another model, or connect it again.`;
  const privacy =
    saved.provider === 'ollama' ? 'Nothing leaves this computer.' : sharing[saved.provider];
  // Another provider on its way in does not take over from a default that works.
  const waiting = providerIds.some((id) => id !== saved.provider && pending(id, state));
  return (
    '<div class="set-panel"><div class="set-row model-now"><span class="set-copy"><span class="set-title">Replies come from</span>' +
    (ready
      ? `<span class="set-hint">${e(privacy ?? '')}</span>`
      : `<span class="set-hint" role="status">${e(missing)}</span>`) +
    (ready && waiting
      ? `<span class="set-hint" role="status">Replies keep coming from ${e(who(saved.provider))} until you choose another.</span>`
      : '') +
    '</span>' +
    `<button type="button" class="jx-button jx-button--secondary act model-current" data-action="panel-default" data-id="" aria-haspopup="dialog" aria-label="${e(ready ? `Default model: ${current}. Change` : 'Choose a model')}"><span>${e(ready ? current : 'Choose a model')}</span>${icon('right')}</button>` +
    '</div></div>'
  );
}

/** The default model, the providers that are connected, and the way to add more. */
export function providersView(saved: Choice, state: ChooserState): string {
  const some = providerIds.some((id) => connected(id, state));
  const local = state.models.get('ollama')?.state;
  // Saying that nothing is connected would be a guess before the accounts answered.
  const checking =
    state.native &&
    !some &&
    (!state.statuses || (saved.provider === 'ollama' && local !== 'failed' && local !== 'ready'));
  if (checking) return '<p class="set-hint" role="status">Checking sign-in…</p>';
  if (!some) return addList(state);
  const shown = providerIds.filter((id) => connected(id, state) || pending(id, state));
  return (
    defaultRow(saved, state) +
    '<h3>Accounts and keys</h3>' +
    rows('Accounts and keys', shown, state, ' row-compact') +
    (shown.length < offeredIds(state).length
      ? act('provider-add', 'Add provider', { className: 'row-add', pictogram: 'plus' })
      : '')
  );
}

import { providerDescriptors } from '@maxelle/providers/catalog';
import { escapeText as e, field, icon, input, select } from '@maxelle/design-system';
import {
  accountPhase,
  customModel,
  isAccountProvider,
  pickModel,
  type ModelDraft,
  type ModelList,
} from '../accounts.js';
import type { AccountLimits, AccountStatuses } from '../../bridge/platform.js';
import { act } from './activity.js';
import { limitsView } from './limits.js';

export interface ChooserState {
  native: boolean;
  statuses: AccountStatuses | undefined;
  limits?: AccountLimits | undefined;
  models: ReadonlyMap<string, ModelList>;
  hasKey: boolean;
}

export const providerNames: Record<string, string> = {
  'codex-sdk': 'ChatGPT',
  'claude-sdk': 'Claude',
  openai: 'OpenAI API key',
  ollama: 'On this computer',
};
export const fallbackModel = (provider: string) =>
  providerDescriptors.find((entry) => entry.id === provider)?.defaultModel ?? '';

const cards = [
  ['codex-sdk', 'Uses your ChatGPT plan.'],
  [
    'claude-sdk',
    'Billed to your Anthropic API account. Claude Pro and Max plans cannot be used in other apps.',
  ],
  ['openai', 'Pay as you go with a key from your OpenAI account.'],
] as const;
const signInLabels = {
  'codex-sdk': 'Sign in with ChatGPT',
  'claude-sdk': 'Sign in with Claude Console',
} as const;

export const sharing: Record<string, string> = {
  'codex-sdk':
    'Sending a message shares your profile and recent conversation with OpenAI through Codex.',
  'claude-sdk':
    'Sending a message shares your profile and recent conversation with Anthropic through Claude.',
  openai:
    'Sending a message shares your profile, the selected agent’s instructions and recent conversation with OpenAI.',
  ollama: 'Start Ollama on this computer and download the model first.',
};

function signIn(provider: 'codex-sdk' | 'claude-sdk', state: ChooserState, settings: boolean) {
  if (!state.native) return '<p class="acct-state">Signing in needs the desktop app.</p>';
  if (!state.statuses) return '<p class="acct-state">Checking sign-in…</p>';
  const status = state.statuses[provider];
  const login = (label: string) => act('account-login', label, { id: provider });
  switch (accountPhase(status)) {
    case 'signed-in':
      return (
        `<p class="acct-state acct-ok">${icon('check')}<span>Signed in${status.label ? ' · ' + e(status.label) : ''}</span></p>` +
        (settings
          ? act('account-logout', 'Sign out', {
              id: provider,
              variant: 'ghost',
              aria: 'Sign out of ' + providerNames[provider],
            })
          : '') +
        (provider === 'codex-sdk' ? limitsView(state.limits) : '')
      );
    case 'waiting':
      return (
        '<p class="acct-state acct-wait"><i aria-hidden="true"></i><span>Finish signing in in your browser</span></p>' +
        act('account-cancel', 'Cancel', { id: provider, variant: 'ghost' })
      );
    case 'failed':
      return `<p class="acct-state" role="alert">${e(status.error)}</p>` + login('Try again');
    default:
      return login(signInLabels[provider]);
  }
}

export function modelPicker(draft: ModelDraft, state: ChooserState): string {
  const list = state.native ? state.models.get(draft.provider) : undefined;
  const typed = draft.model || (draft.custom ? '' : fallbackModel(draft.provider));
  const box = (value: string, shown: boolean) =>
    field(
      'Model name',
      input({
        name: 'model',
        value,
        attrs: { id: 'model-name', maxlength: 100, autocomplete: 'off', required: shown },
      }),
    ).replace('<label class="', `<label${shown ? '' : ' hidden'} class="model-custom `);
  if (!state.native)
    return box(typed, true) + '<p class="hint">Model lists are available in the desktop app.</p>';
  if (!list || list.state === 'loading')
    return box(typed, false) + '<p class="hint model-loading" role="status">Loading models…</p>';
  const retry = act('models-retry', 'Retry', { id: draft.provider, variant: 'ghost' });
  if (list.state === 'failed' || !list.models.length) {
    const why =
      list.state === 'failed'
        ? 'Could not load models: ' + list.error
        : draft.provider === 'ollama'
          ? 'No models are downloaded yet.'
          : 'The provider returned no models.';
    return (
      box(typed, true) + `<div class="model-failed"><p class="hint">${e(why)}</p>${retry}</div>`
    );
  }
  // A new workspace names a common model. When it is not downloaded, offer one that is.
  const unset =
    !draft.custom &&
    draft.model === fallbackModel(draft.provider) &&
    !list.models.some((model) => model.id === draft.model);
  const picked = pickModel(list.models, unset ? '' : draft.model, draft.custom);
  const options = [
    ...list.models.map((model) => ({
      value: model.id,
      label: model.description ? `${model.name} · ${model.description.slice(0, 70)}` : model.name,
    })),
    { value: customModel, label: 'Enter another model...' },
  ];
  return (
    field(
      'Model',
      select({
        name: 'modelChoice',
        options,
        value: picked.selected,
        attrs: { id: 'model-choice' },
      }),
    ) + box(picked.value, picked.selected === customModel)
  );
}

/** Account cards with the local model one step aside. Shared by setup and Settings. */
export function modelChooser(
  draft: ModelDraft,
  state: ChooserState,
  { settings = false, keyField = '' } = {},
): string {
  if (draft.local)
    return (
      '<div class="model-chooser" data-chooser data-key="chooser:local">' +
      '<p class="acct-local"><strong>A model on this computer</strong><span>Ollama. Nothing leaves your machine.</span></p>' +
      (draft.provider === 'ollama' ? modelPicker(draft, state) : '') +
      `<p class="hint">${sharing.ollama}</p>` +
      act('model-cloud', 'Back to accounts', { variant: 'ghost', pictogram: 'left' }) +
      '</div>'
    );
  const chosen = cards.some(([id]) => id === draft.provider) ? draft.provider : '';
  const list = cards
    .map(([id, hint]) => {
      const on = id === chosen;
      return (
        `<li class="acct-card"${on ? ' data-selected' : ''}>` +
        `<button type="button" class="acct-head" data-action="model-choose" data-id="${id}" aria-pressed="${on}"><i aria-hidden="true"></i><span><strong>${providerNames[id]}</strong><small>${hint}</small></span></button>` +
        (isAccountProvider(id)
          ? `<div class="acct-body">${signIn(id, state, settings)}</div>`
          : '') +
        '</li>'
      );
    })
    .join('');
  const ready =
    chosen &&
    (!isAccountProvider(chosen) || !state.native || state.statuses?.[chosen].state === 'signed-in');
  return (
    '<div class="model-chooser" data-chooser data-key="chooser:accounts">' +
    `<ul class="acct-cards" aria-label="Where replies come from">${list}</ul>` +
    (chosen === 'openai' ? keyField : '') +
    (ready
      ? modelPicker(draft, state)
      : chosen
        ? `<input type="hidden" name="model" value="${e(draft.model || fallbackModel(chosen))}">`
        : '') +
    (chosen ? `<p class="hint">${sharing[chosen]}</p>` : '') +
    act('model-local', 'Use a model on this computer instead', {
      variant: 'ghost',
      className: 'acct-quiet',
    }) +
    '</div>'
  );
}

/** The model the draft stands for, or empty while it cannot answer yet. */
export function readyModel(draft: ModelDraft, state: ChooserState): string {
  const { provider, model, custom } = draft;
  if (!provider || (custom && !model)) return '';
  if (!state.native) return model || fallbackModel(provider);
  if (isAccountProvider(provider) && state.statuses?.[provider].state !== 'signed-in') return '';
  if (provider === 'openai' && !state.hasKey) return '';
  const list = state.models.get(provider);
  if (!list || list.state === 'loading') return custom ? model : '';
  if (list.state === 'failed' || !list.models.length)
    return model || (provider === 'ollama' ? '' : fallbackModel(provider));
  return pickModel(list.models, model, custom).value;
}

/** Which model list the chooser is showing, so only that one is fetched. */
export function listedProvider(draft: ModelDraft, state: ChooserState): string {
  if (draft.local) return draft.provider === 'ollama' ? 'ollama' : '';
  if (draft.provider === 'openai') return 'openai';
  if (!isAccountProvider(draft.provider)) return '';
  return state.statuses?.[draft.provider].state === 'signed-in' ? draft.provider : '';
}

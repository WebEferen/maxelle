import { providerDescriptors } from '@maxelle/providers/catalog';
import { escapeText as e, field, input, select } from '@maxelle/design-system';
import {
  accountPhase,
  customModel,
  isAccountProvider,
  pickModel,
  type ModelDraft,
  type ModelList,
} from '../accounts.js';
import type { AccountLimits, AccountStatuses, KeyProvider } from '../../bridge/platform.js';
import { act } from './activity.js';
import { limitsView, reachedLine } from './limits.js';

export interface ChooserState {
  native: boolean;
  statuses: AccountStatuses | undefined;
  limits?: AccountLimits | undefined;
  models: ReadonlyMap<string, ModelList>;
  hasKey: boolean;
  hasGeminiKey?: boolean;
  /** The models of an Ultimate account can be used. */
  maxelle?: boolean;
  /** A model on this computer was asked for in Settings. */
  localAsked?: boolean;
}

export const takesKey = (provider: string): provider is KeyProvider =>
  provider === 'openai' || provider === 'gemini';
export const savedKey = (provider: KeyProvider, state: ChooserState): boolean =>
  provider === 'gemini' ? state.hasGeminiKey === true : state.hasKey;

export const providerNames: Record<string, string> = {
  'codex-sdk': 'ChatGPT',
  'claude-sdk': 'Claude',
  openai: 'OpenAI API key',
  gemini: 'Google Gemini',
  ollama: 'On this computer',
  maxelle: 'Plan quota',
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
  ['gemini', 'Pay as you go with a Gemini API key from Google AI Studio.'],
] as const;
const included = [
  'maxelle',
  'Included in your Maxelle plan. No key or other account needed.',
] as const;
/** Every provider, in the order they are offered. The local one has no card of its own. */
export const providerIds: readonly string[] = [included[0], ...cards.map(([id]) => id), 'ollama'];
/** Without a paid plan the models of the account are not mentioned at all. */
export const offeredIds = (state: ChooserState): readonly string[] =>
  state.maxelle ? providerIds : providerIds.filter((id) => id !== included[0]);
export const providerPayers: Record<string, string> = Object.fromEntries([
  included,
  ...cards,
  ['ollama', 'Free. Runs on this computer.'],
]);
const payers = {
  'codex-sdk': 'uses your plan',
  'claude-sdk': 'billed to your API account',
} as const;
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
  gemini:
    'Sending a message shares your profile, the selected agent’s instructions and recent conversation with Google. Without billing on your key, Google may use it to improve its products.',
  ollama: 'Start Ollama on this computer and download the model first.',
  maxelle:
    'Sending a message shares your profile, the selected agent’s instructions and recent conversation with OpenAI or Anthropic, through Maxelle’s server and the Vercel AI Gateway. None of them may keep it or train on it.',
};

interface AccountRow {
  /** Takes the place of the hint under the name. */
  line?: string;
  /** Stands under the hint. */
  note?: string;
  action?: string;
  alert?: string;
}
function accountRow(provider: 'codex-sdk' | 'claude-sdk', state: ChooserState): AccountRow {
  if (!state.native) return { note: 'Signing in needs the desktop app.' };
  if (!state.statuses) return { note: 'Checking sign-in…' };
  const status = state.statuses[provider];
  const login = (label: string) => act('account-login', label, { id: provider });
  switch (accountPhase(status)) {
    case 'signed-in':
      return {
        line: `Signed in${status.label ? ' · ' + e(status.label) : ''} · ${payers[provider]}`,
      };
    case 'waiting':
      return {
        line: '<span class="acct-wait"><i aria-hidden="true"></i>Finish signing in in your browser</span>',
        action: act('account-cancel', 'Cancel', { id: provider, variant: 'ghost' }),
      };
    case 'failed':
      return { alert: status.error, action: login('Try again') };
    default:
      return { action: login(signInLabels[provider]) };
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

/** Accounts with the local model one step aside, as setup shows them. */
export function modelChooser(
  draft: ModelDraft,
  state: ChooserState,
  { keyField = '' } = {},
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
  const offered = state.maxelle ? [included, ...cards] : cards;
  const chosen = offered.some(([id]) => id === draft.provider) ? draft.provider : '';
  const ready =
    chosen &&
    (!isAccountProvider(chosen) || !state.native || state.statuses?.[chosen].state === 'signed-in');
  const list = offered
    .map(([id, hint]) => {
      const on = id === chosen;
      const row = isAccountProvider(id) ? accountRow(id, state) : {};
      const limits =
        id === 'codex-sdk' && state.statuses?.[id].state === 'signed-in' ? state.limits : undefined;
      const note = row.note || (on ? '' : reachedLine(limits));
      const body = on ? limitsView(limits) + (ready ? modelPicker(draft, state) : '') : '';
      return (
        `<li class="acct-card"${on ? ' data-selected' : ''}>` +
        `<button type="button" class="acct-head" data-action="model-choose" data-id="${id}" aria-pressed="${on}"><i aria-hidden="true"></i><span><strong>${providerNames[id]}</strong><small>${row.line ?? hint}</small>${note ? `<small>${note}</small>` : ''}</span></button>` +
        (row.alert ? `<p class="acct-alert" role="alert">${e(row.alert)}</p>` : '') +
        (row.action ?? '') +
        (body ? `<div class="acct-body">${body}</div>` : '') +
        '</li>'
      );
    })
    .join('');
  return (
    '<div class="model-chooser" data-chooser data-key="chooser:accounts">' +
    `<ul class="acct-cards" aria-label="Where replies come from">${list}</ul>` +
    (takesKey(chosen) ? keyField : '') +
    (chosen && !ready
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
  if (takesKey(provider) && !savedKey(provider, state)) return '';
  const list = state.models.get(provider);
  if (!list || list.state === 'loading') return custom ? model : '';
  if (list.state === 'failed' || !list.models.length)
    return model || (provider === 'ollama' ? '' : fallbackModel(provider));
  return pickModel(list.models, model, custom).value;
}

/** Which model list the chooser is showing, so only that one is fetched. */
export function listedProvider(draft: ModelDraft, state: ChooserState): string {
  if (draft.local) return draft.provider === 'ollama' ? 'ollama' : '';
  if (takesKey(draft.provider) || draft.provider === included[0]) return draft.provider;
  if (!isAccountProvider(draft.provider)) return '';
  return state.statuses?.[draft.provider].state === 'signed-in' ? draft.provider : '';
}

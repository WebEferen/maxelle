import { assistantOf, type Workspace } from '@maxelle/core';
import { escapeText as e, input, field, select, titleBlock } from '@maxelle/design-system';
import { act, plural, sourceNames } from './activity.js';
import { clockTime, relativeTime } from '../relative-time.js';
import { learnableSources, switchRow } from './switches.js';
import {
  modelChooser,
  providerNames,
  readyModel,
  savedKey,
  takesKey,
  type ChooserState,
} from './models.js';
import type { ModelDraft } from '../accounts.js';
import type { SystemPermissions } from '@maxelle/desktop-platform';
import { controlSwitches, systemAccess } from './access.js';
import type { Plan } from '../../../../packages/sync/plan.js';

export const settingsSections = [
  ['profile', 'Profile'],
  ['account', 'Account and sync'],
  ['model', 'Model'],
  ['assistants', 'Other assistants'],
  ['code', 'Code'],
  ['dictation', 'Dictation'],
  ['learning', 'Suggestions'],
  ['permissions', 'Permissions'],
  ['notifications', 'Notifications'],
  ['setup', 'Setup and updates'],
] as const;

const row = (title: string, hint: string, control = '') =>
  `<div class="set-row"><span class="set-copy"><span class="set-title">${e(title)}</span><span class="set-hint">${e(hint)}</span></span>${control}</div>`;
const section = (id: string, title: string, body: string) =>
  `<section class="set-section" id="set-${id}" aria-labelledby="set-${id}-h"><h2 id="set-${id}-h" tabindex="-1">${title}</h2>${body}</section>`;
const panel = (body: string) => `<div class="set-panel">${body}</div>`;
const save = (label: string) =>
  `<div class="set-save"><button type="submit" class="jx-button jx-button--secondary act">${label}</button></div>`;

/** Said only while the choice on screen is not the one in use. */
function stillUsing(s: Workspace, draft: ModelDraft, chooser: ChooserState): string {
  const { provider } = s.settings;
  if (!draft.provider || draft.provider === provider || readyModel(draft, chooser)) return '';
  const until = takesKey(draft.provider)
    ? 'until you save a key'
    : draft.provider === 'ollama'
      ? 'until a model is ready here'
      : 'until you sign in';
  return `<p class="hint" role="status">Replies come from ${e(providerNames[provider] ?? provider)} ${until}.</p>`;
}

function modelSection(s: Workspace, draft: ModelDraft, chooser: ChooserState): string {
  const paid = draft.provider === 'gemini' ? 'gemini' : 'openai';
  const saved = savedKey(paid, chooser);
  const key = chooser.native
    ? panel(
        // Keyed by provider, so a key typed for one is never saved for the other.
        `<form class="set-form" id="key-form" data-key="key:${paid}"><input type="hidden" name="provider" value="${paid}"><p class="set-title">${paid === 'gemini' ? 'Gemini' : 'OpenAI'} key</p><p class="set-hint">` +
          (saved
            ? 'Stored in your system credential store.'
            : 'No key saved. It is kept in your system credential store, never in the workspace.') +
          '</p>' +
          field(
            'API key',
            input({
              type: 'password',
              name: 'key',
              attrs: { maxlength: 512, autocomplete: 'off', required: true },
            }),
          ) +
          '<div class="set-save">' +
          (saved ? act('forget-key', 'Remove key', { id: paid, variant: 'ghost' }) : '') +
          '<button type="submit" class="jx-button jx-button--secondary act">Save key</button></div></form>',
      )
    : '';
  // The key has its own form, so it sits beside the model form instead of inside it.
  return section(
    'model',
    'Default model',
    `<p class="set-lead">For every agent without a model of its own. You choose one in Team, or in a conversation under Model and context.</p><form id="provider-form" class="set-model">` +
      modelChooser(draft, chooser, { settings: true }) +
      stillUsing(s, draft, chooser) +
      '</form>' +
      (takesKey(draft.provider) && !draft.local ? key : ''),
  );
}

const languages = [
  ['', 'System language'],
  ['cs-CZ', 'Čeština'],
  ['de-DE', 'Deutsch'],
  ['en-GB', 'English (UK)'],
  ['en-US', 'English (US)'],
  ['es-ES', 'Español'],
  ['fr-FR', 'Français'],
  ['it-IT', 'Italiano'],
  ['ja-JP', '日本語'],
  ['ko-KR', '한국어'],
  ['nl-NL', 'Nederlands'],
  ['pl-PL', 'Polski'],
  ['pt-BR', 'Português (Brasil)'],
  ['tr-TR', 'Türkçe'],
  ['uk-UA', 'Українська'],
] as const;

function dictationSection(s: Workspace): string {
  return section(
    'dictation',
    'Dictation',
    panel(
      '<div class="set-form">' +
        field(
          'Language you speak',
          select({
            options: languages.map(([value, label]) => ({ value, label })),
            value: s.settings.dictation ?? '',
            attrs: { id: 'dictation-language' },
          }),
        ) +
        '<p class="set-hint">Maxelle turns most European languages into text on this computer and the recording stays here. If it cannot do that for your language, it asks before sending the recording to OpenAI with your saved key.</p></div>',
    ),
  );
}

function learningSection(s: Workspace): string {
  const { attention, localModel, memory, consents } = assistantOf(s);
  return section(
    'learning',
    'Suggestions',
    panel(
      switchRow(
        'suggestions',
        'Suggestions',
        'Maxelle offers help with meetings, tasks and unfinished business. You decide each time.',
        attention.enabled,
      ) +
        switchRow(
          'suggestion-notifications',
          'Suggestion notifications',
          'When Maxelle is in the background, a suggestion can show as a system notification with its title.',
          attention.notifications,
          !attention.enabled,
        ) +
        switchRow(
          'open-items',
          'Promises and replies you owe',
          'After a reply, the model that answers in that conversation also reads your new messages there and notes what is still open. With a cloud model it is one more request on your key.',
          consents.openItems === true,
          !attention.enabled,
        ) +
        switchRow(
          'agent-memory',
          'Agents learn from conversations',
          'After a reply an agent can save a lasting preference or fact. You see each note under the message and can undo it.',
          consents.agentMemory !== false,
        ) +
        row(
          'Memory',
          memory.length
            ? plural(memory.length, 'note') + ' you can read and edit.'
            : 'No notes yet.',
          act('assist-memory', 'Open memory'),
        ),
    ) +
      panel(
        '<form id="assist-local-form" class="set-form">' +
          field(
            'Local model for briefs (optional)',
            input({
              name: 'localModel',
              value: localModel,
              attrs: { maxlength: 160, placeholder: 'For example, llama3.2', autocomplete: 'off' },
            }),
          ) +
          '<p class="set-hint">Only picks which facts go into a brief, using Ollama on this computer. Without it, simple rules pick them.</p>' +
          save('Save') +
          '</form>',
      ),
  );
}

export interface CloudSetting {
  plan: Plan;
  signedIn: boolean;
}
/** Opening and removing the cloud computer, for those who have one. */
const cloudPanel = (cloud: CloudSetting | undefined) =>
  !cloud || cloud.plan === 'basic'
    ? ''
    : panel(
        row(
          'Cloud computer',
          cloud.signedIn
            ? 'Open it to sign in to websites. Removing it deletes all its files.'
            : 'Sign in under Account and sync to use it.',
          cloud.signedIn
            ? act('remote-open', 'Open') +
                act('remote-erase', 'Remove', {
                  variant: 'ghost',
                  aria: 'Remove the cloud computer and everything on it',
                })
            : '',
        ),
      );

function permissionSection(
  s: Workspace,
  now: Date,
  system: SystemPermissions,
  cloud?: CloudSetting,
): string {
  const { routines, consents } = assistantOf(s);
  const prepared = routines.answers
    .map((answer) => {
      const allowed = answer.answer === 'allow';
      const expired = allowed && answer.expiresAt !== '' && answer.expiresAt <= now.toISOString();
      const hint = !allowed
        ? 'You said no. Maxelle will not ask again.'
        : expired
          ? 'Permission expired.'
          : 'Allowed' +
            (answer.expiresAt
              ? `, expires in ${Math.max(1, Math.round((Date.parse(answer.expiresAt) - now.getTime()) / 86_400_000))} days.`
              : '.');
      return row(
        answer.label,
        hint,
        allowed && !expired
          ? act('assist-revoke', 'Revoke', {
              id: answer.routineId,
              aria: 'Revoke background preparation for ' + answer.label,
            })
          : act('assist-routine-forget', 'Forget', {
              id: answer.routineId,
              variant: 'ghost',
              aria: 'Forget the routine ' + answer.label,
            }),
      );
    })
    .join('');
  return section(
    'permissions',
    'Permissions',
    '<h3>Doing things for you</h3>' +
      controlSwitches(
        'control:',
        {
          browser: consents.browserControl !== false,
          computer: consents.computerControl === true,
          ...(cloud ? { cloud: { plan: cloud.plan, on: consents.cloudControl !== false } } : {}),
        },
        system,
      ) +
      cloudPanel(cloud) +
      panel(
        row(
          'Websites in Maxelle',
          'Sign-ins and other data that websites keep in the built-in browser.',
          act('web-forget', 'Forget all', {
            variant: 'ghost',
            aria: 'Forget all website sign-ins and data',
          }),
        ),
      ) +
      '<h3>System permissions</h3>' +
      systemAccess(system) +
      '<h3>Learn from</h3><p class="set-lead">Turning one off deletes the activity learned from it. Memory notes stay until you delete them.</p>' +
      panel(
        learnableSources
          .map(([source, consequence]) =>
            switchRow(
              'source:' + source,
              sourceNames[source],
              consequence,
              routines.enabled && routines.sources.includes(source),
            ),
          )
          .join(''),
      ) +
      '<h3>Background preparation</h3>' +
      panel(
        prepared ||
          '<p class="set-hint set-only">None yet. Maxelle asks before it prepares anything for a routine.</p>',
      ) +
      '<h3>Cloud models</h3>' +
      panel(
        switchRow(
          'cloud-memory',
          'Send memory notes to cloud models',
          'Confirmed notes go along with messages you send to OpenAI, Gemini, Claude or Codex. Off, only a local model sees them.',
          consents.cloudMemory,
        ),
      ) +
      '<p class="set-lead set-honest">Maxelle never watches your screen in the background. It looks only while a task you started is running.</p>',
  );
}

function notificationSection(s: Workspace, now: Date): string {
  const { attention } = assistantOf(s);
  const focused = attention.focusUntil > now.toISOString();
  return section(
    'notifications',
    'Notifications',
    panel(
      switchRow(
        'reminders',
        'Notifications',
        'For replies you have not seen, reminders and questions from your agents, while Maxelle is open. The app icon shows how many conversations wait.',
        s.settings.notifications,
      ) +
        row(
          'Focus time',
          focused
            ? `Focusing until ${clockTime(new Date(attention.focusUntil))} (${relativeTime(attention.focusUntil, now)}).`
            : 'Holds back questions and suggestions for an hour.',
          focused ? act('assist-focus-end', 'End focus') : act('assist-focus', 'Focus for 1 hour'),
        ),
    ) +
      panel(
        '<form id="assist-quiet-form" class="set-form"><p class="set-title">Quiet hours</p><p class="set-hint">No questions or suggestions between these times. Leave both empty to turn off.</p><div class="set-pair">' +
          field('From', input({ type: 'time', name: 'quietStart', value: attention.quietStart })) +
          field('To', input({ type: 'time', name: 'quietEnd', value: attention.quietEnd })) +
          '</div>' +
          save('Save quiet hours') +
          '</form>',
      ),
  );
}

export function settingsView(
  s: Workspace,
  draft: ModelDraft,
  chooser: ChooserState,
  system: SystemPermissions = { platform: '', permissions: [] },
  now = new Date(),
  updates = '',
  account = '',
  cloud?: CloudSetting,
  assistants = '',
  code = '',
) {
  return (
    '<section class="page studio-page settings-page" data-key="page:settings" data-drafts>' +
    titleBlock('Settings') +
    '<div class="set-layout"><nav class="set-nav" aria-label="Settings sections">' +
    settingsSections
      .map(
        ([id, label], index) =>
          `<button type="button" data-action="assist-section" data-id="${id}"${index ? '' : ' aria-current="true"'}>${label}</button>`,
      )
      .join('') +
    '</nav><div class="set-body">' +
    section(
      'profile',
      'Profile',
      panel(
        '<form id="profile-form" class="set-form">' +
          field(
            'Name',
            input({
              name: 'name',
              value: s.profile.name,
              attrs: { maxlength: 80, autocomplete: 'given-name', required: true },
            }),
          ) +
          field(
            'What should your team know about you? (optional)',
            '<textarea name="about" rows="2" maxlength="1600" placeholder="Your interests, your work or what you would like help with.">' +
              e(s.profile.about) +
              '</textarea>',
          ) +
          save('Save profile') +
          '</form>',
      ),
    ) +
    section('account', 'Account and sync', account) +
    modelSection(s, draft, chooser) +
    section('assistants', 'Other assistants', assistants) +
    section('code', 'Code', code) +
    dictationSection(s) +
    learningSection(s) +
    permissionSection(s, now, system, cloud) +
    notificationSection(s, now) +
    section(
      'setup',
      'Setup and updates',
      panel(
        updates +
          row(
            'Replay setup',
            'Walk through the first steps again with your current answers. Nothing is erased.',
            act('assist-replay', 'Replay setup'),
          ),
      ),
    ) +
    '</div></div></section>'
  );
}

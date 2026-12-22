import { providerDescriptors } from '@maxelle/providers/catalog';
import { assistantOf, type Workspace } from '@maxelle/core';
import type { RoutineSource } from '@maxelle/emotion';
import type { UIState } from '../types.js';
import { automationCard } from '../issue-automation.js';
import { escapeText as e, input, field, selectField, titleBlock } from '@maxelle/design-system';
import { act, plural, sourceNames } from './activity.js';
import { clockTime, relativeTime } from '../relative-time.js';

export const settingsSections = [
  ['profile', 'Profile'],
  ['model', 'Model'],
  ['learning', 'Learning and suggestions'],
  ['permissions', 'Permissions'],
  ['notifications', 'Notifications and quiet hours'],
  ['automation', 'Agent automation'],
  ['setup', 'Setup'],
] as const;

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
const row = (title: string, hint: string, control = '') =>
  `<div class="set-row"><span class="set-copy"><span class="set-title">${e(title)}</span><span class="set-hint">${e(hint)}</span></span>${control}</div>`;
const section = (id: string, title: string, body: string) =>
  `<section class="set-section" id="set-${id}" aria-labelledby="set-${id}-h"><h2 id="set-${id}-h" tabindex="-1">${title}</h2>${body}</section>`;
const panel = (body: string) => `<div class="set-panel">${body}</div>`;
const save = (label: string) =>
  `<div class="set-save"><button type="submit" class="jx-button jx-button--secondary act">${label}</button></div>`;

export const usesKey = (provider: string) => provider === 'openai' || provider === 'codex-sdk';

function modelSection(s: Workspace, ui: UIState, native: boolean): string {
  const { provider, model } = s.settings;
  const key = native
    ? panel(
        '<form class="set-form" id="key-form"><p class="set-title">OpenAI key</p><p class="set-hint">' +
          (ui.hasKey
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
          (ui.hasKey ? act('forget-key', 'Remove key', { variant: 'ghost' }) : '') +
          '<button type="submit" class="jx-button jx-button--secondary act">Save key</button></div></form>',
      )
    : '';
  return section(
    'model',
    'Model',
    panel(
      '<form id="provider-form" class="set-form">' +
        selectField('Provider', {
          name: 'provider',
          options: providerDescriptors.map((p) => ({ value: p.id, label: p.label })),
          value: provider,
          attrs: { id: 'provider' },
        }) +
        field(
          'Model name',
          input({
            name: 'model',
            value: model,
            attrs: { required: true, maxlength: 100, id: 'model-name' },
          }),
        ) +
        `<p id="provider-hint" class="set-hint">${providerHint(provider, native)}</p>` +
        save('Save model') +
        '</form>',
    ) + key,
  );
}

function learningSection(s: Workspace): string {
  const { attention, localModel, memory } = assistantOf(s);
  return section(
    'learning',
    'Learning and suggestions',
    panel(
      switchRow(
        'suggestions',
        'Suggestions',
        'Maxelle points out meetings and tasks that need attention, on the Activity page.',
        attention.enabled,
      ) +
        switchRow(
          'suggestion-notifications',
          'Suggestion notifications',
          'When Maxelle is in the background, a suggestion can show as a system notification with its title.',
          attention.notifications,
          !attention.enabled,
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

function permissionSection(s: Workspace, now: Date): string {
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
          'Confirmed notes go along with messages you send to OpenAI, Claude or Codex. Off, only a local model sees them.',
          consents.cloudMemory,
        ),
      ) +
      '<p class="set-lead set-honest">Maxelle cannot watch your screen or act towards other people. Neither exists yet, so there is nothing to switch on.</p>',
  );
}

function notificationSection(s: Workspace, now: Date): string {
  const { attention } = assistantOf(s);
  const focused = attention.focusUntil > now.toISOString();
  return section(
    'notifications',
    'Notifications and quiet hours',
    panel(
      switchRow(
        'reminders',
        'Reminder notifications',
        'While Maxelle is open it checks due reminders and shows the task or event title.',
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

export function settingsView(s: Workspace, ui: UIState, native: boolean, now = new Date()) {
  return (
    '<section class="page studio-page settings-page" data-key="page:settings">' +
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
    modelSection(s, ui, native) +
    learningSection(s) +
    permissionSection(s, now) +
    notificationSection(s, now) +
    `<div class="set-section" id="set-automation">${automationCard(s, native)}</div>` +
    section(
      'setup',
      'Setup',
      panel(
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
export function providerHint(provider: string, native: boolean) {
  if (!native)
    return 'You can save notes in the browser preview. Model replies and API keys are available in the desktop app.';
  if (provider === 'claude-sdk')
    return 'Start Maxelle with ANTHROPIC_API_KEY configured. Sending a turn shares your profile and recent conversation with Anthropic through the Claude Agent SDK.';
  if (provider === 'codex-sdk')
    return 'Uses your saved OpenAI key or CODEX_API_KEY. Sending a turn shares your profile and recent conversation with OpenAI through the Codex SDK.';
  return provider === 'openai'
    ? 'Sending a message shares your profile, the selected agent’s instructions and recent conversation with OpenAI.'
    : 'Start Ollama on this computer and download the selected model first.';
}

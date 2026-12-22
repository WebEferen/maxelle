import { providerDescriptors } from '@maxelle/providers/catalog';
import type { Workspace } from '@maxelle/core';
import type { UIState } from '../types.js';
import { automationCard } from '../issue-automation.js';
import {
  escapeText as e,
  icon,
  button as controlButton,
  input,
  field,
  selectField,
  titleBlock,
} from '@maxelle/design-system';
import { button, submit } from './shared.js';

export function welcome(s: Workspace) {
  return (
    '<main class="setup"><div class="setup-body"><img class="welcome-art" src="./assets/maxelle.svg" alt=""><span class="eyebrow">Maxelle</span><h1>What’s your name?</h1><p class="muted">This is how your team will address you.</p><form id="profile-form" class="stack">' +
    profileFields(s) +
    controlButton({
      type: 'submit',
      label: 'Meet your team',
      variant: 'primary',
      icon: icon('arrow'),
      className: 'primary',
    }) +
    '</form></div></main>'
  );
}
function profileFields(s: Workspace) {
  return (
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
    )
  );
}

export function settingsView(s: Workspace, ui: UIState, native: boolean) {
  const { provider, model, notifications } = s.settings;
  return (
    '<section class="page settings-page">' +
    titleBlock('Settings') +
    '<div class="settings-grid"><div class="card stack"><h2>Your profile</h2><form id="profile-form" class="stack">' +
    profileFields(s) +
    '' +
    submit('Save profile', 'secondary') +
    '</form></div>' +
    '<div class="card stack"><h2>Conversation model</h2><form id="provider-form" class="stack">' +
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
    '<p id="provider-hint" class="small muted">' +
    providerHint(provider, native) +
    '</p>' +
    submit('Save model', 'secondary') +
    '</form>' +
    (native
      ? '<div class="key-block"><strong>OpenAI key</strong><p class="small muted">' +
        (ui.hasKey ? 'Key stored in your system credential store.' : 'No key saved.') +
        '</p><form class="stack" id="key-form">' +
        field(
          'API key',
          input({
            type: 'password',
            name: 'key',
            attrs: { maxlength: 512, autocomplete: 'off', required: true },
          }),
        ) +
        '<div class="actions">' +
        submit('Save key', 'secondary') +
        '' +
        (ui.hasKey ? button('forget-key', 'Remove key') : '') +
        '</div></form></div>'
      : '') +
    '</div>' +
    '<div class="card stack"><h2>Reminders</h2><p class="small muted">While Maxelle is open, it checks due reminders. Notifications display the task or event title.</p>' +
    button('notifications', notifications ? 'Turn off notifications' : 'Enable notifications') +
    '</div>' +
    automationCard(s, native) +
    '</div></section>'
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

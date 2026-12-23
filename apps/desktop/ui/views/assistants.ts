import { escapeText as e, field, input } from '@maxelle/design-system';
import type { OtherAssistants } from '../assistants.js';
import { act } from './activity.js';

export function assistantsSection(view: OtherAssistants['view']): string {
  if (!view) return '<p class="set-lead">Available in the desktop app.</p>';
  return (
    '<p class="set-lead">Talk to an assistant you already run on this computer, and mention it like an agent. It gets only what you write in that conversation, without your files, memory and connected services. It works with its own tools and permissions, so connect only one you trust. Maxelle shows its replies and never acts on them.</p>' +
    view
      .map(
        ({ assistant: { id, name, secret, setup }, address, connected }) =>
          `<div class="set-panel"><form class="set-form" id="outside-${id}"><p class="set-title">${e(name)}${connected ? ' · Connected' : ''}</p><p class="set-hint">${e(setup)}</p>` +
          field(
            'Address',
            input({
              name: 'address',
              value: address,
              attrs: { maxlength: 200, autocomplete: 'off', required: true },
            }),
          ) +
          field(
            secret,
            input({
              type: 'password',
              name: 'key',
              attrs: {
                maxlength: 4096,
                autocomplete: 'off',
                ...(connected ? { placeholder: 'Saved' } : { required: true }),
              },
            }),
          ) +
          '<div class="set-save">' +
          (connected ? act('outside-remove', 'Disconnect', { id, variant: 'ghost' }) : '') +
          `<button type="submit" class="jx-button jx-button--secondary act">${connected ? 'Save' : 'Connect'}</button></div></form></div>`,
      )
      .join('')
  );
}

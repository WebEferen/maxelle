import { escapeText as e, field, icon, input } from '@maxelle/design-system';
import type { OtherAssistants } from '../assistants.js';
import { act } from './activity.js';

type Entry = NonNullable<OtherAssistants['view']>[number];

const status = ({ connected, reachable, address }: Entry) =>
  !connected
    ? 'Not connected'
    : reachable
      ? 'Connected · ' + address.replace(/^https?:\/\//, '')
      : 'Cannot reach it';

export function assistantsSection(view: OtherAssistants['view']): string {
  if (!view) return '<p class="set-lead">Available in the desktop app.</p>';
  return (
    '<p class="set-lead">Talk to an assistant you already run on this computer, and mention it like an agent.</p>' +
    '<ul class="set-panel row-list row-compact" aria-label="Other assistants">' +
    view
      .map((entry) => {
        const { id, name } = entry.assistant;
        return (
          `<li class="set-row" data-key="outside:${id}"><span class="row-glyph">${icon('computer')}</span>` +
          `<span class="set-copy"><span class="set-title">${e(name)}</span><span class="set-hint">${e(status(entry))}</span></span>` +
          act('outside-open', entry.connected ? 'Edit' : 'Connect', {
            id,
            variant: 'ghost',
            aria: (entry.connected ? 'Edit ' : 'Connect ') + name,
          }) +
          '</li>'
        );
      })
      .join('') +
    '</ul>'
  );
}

/** Where the decision to connect is made, with everything it means. */
export function assistantDialog({ assistant, address, connected }: Entry): string {
  const { id, name, secret, steps } = assistant;
  return (
    `<form class="stack" id="outside-${id}">` +
    `<p class="hint">${e(name)} gets only what you write in that conversation, without your files, memory and connected services. It works with its own tools and permissions, so connect only one you trust. Maxelle shows its replies and never acts on them.</p>` +
    '<ol class="outside-steps">' +
    steps
      .map(
        ({ text, lines }) =>
          `<li>${e(text)}` +
          lines
            .map(
              (line) =>
                `<span class="outside-line"><code>${e(line)}</code>${act('copy-code', 'Copy', { variant: 'ghost', aria: 'Copy ' + line })}</span>`,
            )
            .join('') +
          '</li>',
      )
      .join('') +
    `<li>Enter the address and the ${e(secret)} below.</li></ol>` +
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
    '<div class="form-actions">' +
    (connected ? act('outside-remove', 'Disconnect', { id, variant: 'ghost' }) : '') +
    `<button type="submit" class="jx-button jx-button--primary act">${connected ? 'Save' : 'Connect'}</button></div></form>`
  );
}

import type { Message } from '@maxelle/core';
import { button as control, field, icon, input } from '@maxelle/design-system';
import type { ConnectProgress } from '../connects.js';
import { connectorMark, tokenGuide } from '../integration-catalog.js';
import { action as btn, escapeText as e } from '../view-helpers.js';

const hostOf = (url: string) => {
  if (!url) return 'On this Mac';
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
};
const secret = (name: string, label: string, placeholder = '') =>
  field(
    label,
    input({
      type: 'password',
      name,
      attrs: {
        required: true,
        maxlength: 4096,
        autocomplete: 'off',
        spellcheck: 'false',
        placeholder,
      },
    }),
  );

const row = (title: string, about: string, known?: ConnectProgress['known']) =>
  `<ul><li><span class="plan-icon">${connectorMark(known)}</span><span class="plan-copy"><strong>${e(title)}</strong><small>${e(about)}</small></span></li></ul>`;
const foot = (text: string, actions: string) =>
  `<div class="plan-foot"><span>${e(text)}</span>${actions}</div>`;
const guide = (steps: readonly string[]) =>
  `<details class="connector-guide"><summary>Where do I get this?</summary><ol class="guide-steps">${steps.map((step) => `<li>${e(step)}</li>`).join('')}</ol></details>`;

/** The protected field: what is typed here skips the conversation and every model. */
function vault(id: string, fields: string, note: string, steps: readonly string[]): string {
  return `<form id="connect-form" class="connect-form" data-key="connect:${e(id)}" data-id="${e(id)}">
    ${fields}
    <p class="connect-safe">${icon('key')}<span>${e(note)}</span></p>
    ${steps.length ? guide(steps) : ''}
    <div class="connect-actions">${btn('connect-dismiss', 'Not now', { id })}${control({ type: 'submit', variant: 'primary', label: 'Connect' })}</div></form>`;
}

function chooser(id: string, service: string, now: ConnectProgress): string {
  const options = now.options
    .map(
      (option, index) =>
        `<li><button type="button" class="connect-option" data-action="connect-pick" data-id="${e(id)}:${index}"><strong>${e(option.name)}</strong><span>${e(hostOf(option.url))}</span>${option.about ? `<small>${e(option.about)}</small>` : ''}</button></li>`,
    )
    .join('');
  return (
    (options
      ? now.options.every((option) => option.provider !== 'custom')
        ? `<p class="connect-lead">Which one?</p><ul class="connect-options">${options}</ul>`
        : `<p class="connect-lead">Servers for ${e(service)}. Anyone can publish in the MCP directory, so pick the one whose address belongs to the service.</p><ul class="connect-options">${options}</ul>`
      : `<p class="connect-lead">The MCP directory has no server for ${e(service)}.</p>`) +
    `<form id="connect-form" class="connect-form" data-key="connect-address:${e(id)}" data-id="${e(id)}">${field(
      options ? 'Or enter another address' : 'Enter its address',
      input({
        type: 'url',
        name: 'address',
        attrs: {
          required: true,
          maxlength: 1024,
          autocomplete: 'off',
          placeholder: 'https://example.com/mcp',
        },
      }),
    )}<div class="connect-actions">${btn('connect-dismiss', 'Not now', { id })}${control({ type: 'submit', variant: options ? 'secondary' : 'primary', label: 'Check address' })}</div></form>`
  );
}

function body(id: string, service: string, now: ConnectProgress | undefined): string {
  const name = now?.target?.name ?? service;
  const host = now?.target ? hostOf(now.target.url) : '';
  if (!now)
    return (
      row(name, 'Waiting to be connected') +
      foot('Set it up?', btn('connect-start', 'Connect', { id, className: 'primary' }))
    );
  if (now.phase === 'looking') return row(name, 'Looking for its server…');
  if (now.phase === 'choose') return chooser(id, service, now);
  if (now.phase === 'failed')
    return (
      row(name, host || 'Not connected', now.known) +
      `<p class="connect-problem" role="alert">${e(now.text)}</p>` +
      foot(
        '',
        btn('connect-dismiss', 'Not now', { id }) + btn('connect-again', 'Try again', { id }),
      )
    );
  if (now.phase === 'working') return row(name, host, now.known) + foot(now.text + '…', '');
  if (now.phase === 'waiting')
    return (
      row(name, host, now.known) +
      foot('Finish signing in in your browser', btn('connect-stop', 'Cancel', { id }))
    );
  const problem = now.text ? `<p class="connect-problem" role="alert">${e(now.text)}</p>` : '';
  const provider = now.target?.provider ?? '';
  if (now.access === 'key') {
    const known = tokenGuide(now.known);
    return (
      row(name, host, now.known) +
      problem +
      vault(
        id,
        secret('token', known.label, known.placeholder),
        `Goes only to ${host}. It is stored encrypted on this computer and never reaches the conversation or a model.`,
        provider === 'custom' ? [] : known.steps,
      )
    );
  }
  if (now.access === 'own-app')
    return (
      row(name, host, now.known) +
      problem +
      vault(
        id,
        secret('clientId', 'Client ID') + secret('clientSecret', 'Client secret'),
        'This service lets in only registered apps. Both values are stored encrypted on this computer and never reach a model.',
        tokenGuide(now.known).steps,
      )
    );
  return (
    row(name, host, now.known) +
    problem +
    foot(
      now.access !== 'open'
        ? 'You sign in on its own page'
        : now.target?.url
          ? 'No account needed'
          : 'macOS asks for permission',
      (now.takesKey ? btn('connect-key', 'Use a key', { id, className: 'text-button' }) : '') +
        btn('connect-dismiss', 'Not now', { id, className: 'text-button' }) +
        btn('connect-go', now.access === 'open' ? 'Connect' : 'Sign in', {
          id,
          className: 'primary',
        }),
    )
  );
}

/** Finds, asks for access and connects a service, right under the reply that offered it. */
export function connectCard(message: Message, now: ConnectProgress | undefined): string {
  const { connect, id } = message;
  if (!connect || connect.state === 'dismissed') return '';
  const inside =
    connect.state === 'connected'
      ? row(connect.service, now?.text || 'Connected', now?.known) +
        foot('Agents can read from it now', btn('go', 'Open', { id: 'integrations' }))
      : body(id, connect.service, now);
  return `<section class="plan-card connect-card" data-drafts data-state="${connect.state}" aria-label="Connection for ${e(connect.service)}">${inside}</section>`;
}

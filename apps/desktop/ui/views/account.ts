import { escapeText as e, field, input } from '@maxelle/design-system';
import { renderSVG } from 'uqr';
import { pairText } from '../../../../packages/sync/pair.js';
import type { CloudView } from '../cloud-sync.js';
import { relativeTime } from '../relative-time.js';
import { act } from './activity.js';
import { planPanel } from './plan.js';
import { switchRow } from './switches.js';

const row = (title: string, hint: string, control = '', live = false) =>
  `<div class="set-row"><span class="set-copy"><span class="set-title">${e(title)}</span><span class="set-hint"${live ? ' role="status"' : ''}>${e(hint)}</span></span>${control}</div>`;
const problem = (error: string) =>
  error ? `<p class="set-hint set-problem" role="alert">${e(error)}</p>` : '';

const what =
  '<p class="set-lead">Your conversations, tasks, calendar, agents, automations and profile sync. They are encrypted on this device first, so nobody at Maxelle can read them. Memory and learned routines stay in use on this device, and your phone gets an encrypted copy to show you. Connections do not sync.</p>';

export function accountSection(view: CloudView | undefined, now: Date): string {
  if (!view) return '<p class="set-lead">Syncing between devices works in the desktop app.</p>';
  const { state, label, error, syncing, last } = view;
  if (state === 'off')
    return (
      what +
      planPanel(view.plan) +
      '<div class="set-panel">' +
      row(
        'Use Maxelle on more than one device',
        'Optional. Without an account everything works as before.',
        act('cloud-sign-in', 'Sign in', { variant: 'primary' }),
      ) +
      '</div>' +
      problem(error)
    );
  if (state === 'signing-in')
    return (
      '<div class="set-panel">' +
      row(
        'Finish signing in in your browser',
        'This page continues by itself.',
        act('cloud-cancel', 'Cancel', { variant: 'ghost' }),
        true,
      ) +
      '</div>'
    );
  if (state === 'code')
    return (
      '<div class="set-panel"><form id="cloud-code-form" class="set-form"><p class="set-title">Enter your sync code</p>' +
      '<p class="set-hint">On the device you already use, open Settings, Account and sync, and choose Show code.</p>' +
      field(
        'Sync code',
        input({
          name: 'code',
          attrs: {
            maxlength: 60,
            autocomplete: 'off',
            spellcheck: 'false',
            autocapitalize: 'characters',
            required: true,
          },
        }),
      ) +
      '<div class="set-save">' +
      act('cloud-leave', 'Sign out', { variant: 'ghost' }) +
      '<button type="submit" class="jx-button jx-button--secondary act">Continue</button></div></form></div>' +
      problem(error) +
      '<p class="set-hint">Lost the code? <button type="button" class="set-link" data-action="cloud-erase">Delete the synced copy</button> and start again from this device.</p>'
    );
  return (
    what +
    planPanel(view.plan) +
    '<div class="set-panel">' +
    row(
      label || 'Signed in',
      syncing ? 'Syncing…' : last ? `Synced ${relativeTime(last, now)}.` : 'Not synced yet.',
      act('cloud-now', 'Sync now', { attrs: { disabled: syncing } }),
      true,
    ) +
    row(
      'Sync code',
      'A new device asks for it. We never see it, so we cannot restore it.',
      act('cloud-code', 'Show code'),
    ) +
    switchRow(
      'cloud-keys',
      'Sync API keys',
      'Your OpenAI and Anthropic keys reach your other devices, encrypted with your sync code. ChatGPT and Claude sign-ins stay here.',
      view.keys,
    ) +
    '</div>' +
    problem(error) +
    '<div class="set-save">' +
    act('cloud-erase', 'Delete the synced copy', { variant: 'ghost' }) +
    act('cloud-leave', 'Sign out', { variant: 'ghost' }) +
    '</div>'
  );
}

export const codeDialog = (code: string): string =>
  '<div class="cloud-pair"><p>Open Maxelle on your phone, sign in and choose Scan the code.</p>' +
  `<div class="cloud-qr" role="img" aria-label="QR code with your sync code">${renderSVG(pairText(code), { ecc: 'M', border: 4 })}</div>` +
  '<details><summary>Enter it manually</summary>' +
  `<p class="cloud-code" translate="no">${e(code)}</p>` +
  '<p class="set-hint">Keep it in your password manager. Anyone with this code and your sign-in can read your data.</p>' +
  act('cloud-code-copy', 'Copy code') +
  '</details></div>';

export const eraseDialog = (): string =>
  '<p>The encrypted copy is deleted from our servers and syncing stops on all your devices. What is on each device stays there. This cannot be undone.</p>' +
  `<div class="form-actions">${act('close', 'Keep it', { variant: 'ghost' })}${act('cloud-erase-yes', 'Delete the copy', { variant: 'primary' })}</div>`;

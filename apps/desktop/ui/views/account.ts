import { escapeText as e, field, input } from '@maxelle/design-system';
import { renderSVG } from 'uqr';
import { cloudWork } from '../../../../packages/sync/plan.js';
import { emailSignIn } from '../../../../packages/sync/cloud.js';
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

/** Google, GitHub and, while a mail server works, a code by email. */
function signIn(error: string, email: boolean): string {
  return (
    '<div class="set-panel"><div class="set-form">' +
    '<div><p class="set-title">Use Maxelle on more than one device</p>' +
    '<p class="set-hint">Optional. Without an account everything works as before.</p></div>' +
    '<div class="cloud-providers">' +
    act('cloud-google', 'Continue with Google', { variant: 'primary' }) +
    act('cloud-github', 'Continue with GitHub') +
    '</div>' +
    (email
      ? '<form id="cloud-email-form" class="cloud-email" data-drafts>' +
        field(
          'Email',
          input({
            name: 'email',
            type: 'email',
            attrs: { autocomplete: 'email', maxlength: 254, required: true },
          }),
        ) +
        '<button type="submit" class="jx-button jx-button--secondary act">Continue</button></form>'
      : '') +
    '</div></div>' +
    problem(error)
  );
}

function codeFromEmail(
  { email, resendAt }: NonNullable<CloudView['mail']>,
  error: string,
  now: Date,
): string {
  const wait = now.getTime() < resendAt;
  return (
    `<div class="set-panel"><form id="cloud-otp-form" class="set-form" data-drafts data-key="${e(email)}">` +
    '<div><p class="set-title">Check your email</p>' +
    `<p class="set-hint" role="status">Enter the 6 digit code sent to ${e(email)}.${wait ? ' You can ask for a new one after a minute.' : ''}</p></div>` +
    field(
      'Code',
      input({
        name: 'otp',
        attrs: {
          autocomplete: 'one-time-code',
          inputmode: 'numeric',
          spellcheck: 'false',
          required: true,
          ...(error ? { 'aria-invalid': 'true' } : {}),
        },
      }),
    ) +
    '<div class="set-save">' +
    act('cloud-cancel', 'Use another email', { variant: 'ghost' }) +
    act('cloud-resend', 'Resend code', { variant: 'ghost', attrs: { disabled: wait } }) +
    '<button type="submit" class="jx-button jx-button--secondary act">Continue</button></div></form></div>' +
    problem(error)
  );
}

export function accountSection(
  view: CloudView | undefined,
  now: Date,
  email: boolean = emailSignIn,
): string {
  if (!view) return '<p class="set-lead">Syncing between devices works in the desktop app.</p>';
  const { state, label, error, syncing, last } = view;
  if (state === 'off')
    return (
      what +
      planPanel(view) +
      (email && view.mail ? codeFromEmail(view.mail, error, now) : signIn(error, email))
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
      '<p class="set-hint">This computer syncs once it has the code of the device you signed in on first. On a phone, open Settings and choose Show sync code. On a computer, open Settings, Account and sync, and choose Show code.</p>' +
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
    planPanel(view) +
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
      'Your OpenAI, Gemini and Anthropic keys reach your other devices, encrypted with your sync code. ChatGPT and Claude sign-ins stay here.',
      view.keys,
    ) +
    (view.work && view.plan !== 'basic'
      ? switchRow('cloud-work', cloudWork.title, cloudWork.hint, view.work.on)
      : '') +
    '</div>' +
    problem(error) +
    '<div class="set-save">' +
    act('cloud-delete', 'Delete account', { variant: 'ghost' }) +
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

export const deleteDialog = (): string =>
  '<p>Your account and the encrypted copy are deleted from our servers and you are signed out on every device. What is on each device stays there. This cannot be undone.</p>' +
  `<div class="form-actions">${act('close', 'Keep it', { variant: 'ghost' })}${act('cloud-delete-yes', 'Delete account', { variant: 'primary' })}</div>`;

/** Without the code, this device goes on with a new copy. */
export const eraseDialog = (lost: boolean): string =>
  `<p>The encrypted copy is deleted from our servers and syncing stops on ${lost ? 'your other devices' : 'all your devices'}. What is on each device stays there. ${lost ? 'You stay signed in, and this device starts a new copy with a new code. ' : ''}This cannot be undone.</p>` +
  `<div class="form-actions">${act('close', 'Keep it', { variant: 'ghost' })}${act('cloud-erase-yes', 'Delete the copy', { variant: 'primary' })}</div>`;

import { renderSVG } from 'uqr';
import { icon } from '@maxelle/design-system';
import { action as btn, escapeText as e, field, input } from '../view-helpers.js';
import type { CloudView } from '../cloud-sync.js';
import type { ApprovedPhone, LiveView } from '../approvals.js';

const views: [view: LiveView, title: string, hint: string][] = [
  ['cloud', 'Cloud computer', 'See it and use it'],
  ['watch', 'Browser of this computer', 'See what an agent does there'],
  ['screen', 'Whole screen of this computer', 'See everything on it, also other apps'],
  ['control', 'Control of this computer', 'Click and type in what the phone may see'],
];

/** The way from nothing to a phone that syncs and approves. It is on the page in every state. */
function phoneSteps(state: CloudView['state']): string {
  const now = state === 'on' ? 2 : state === 'code' ? 1 : 0;
  const steps: [title: string, hint: string, control?: string][] = [
    [
      'Sign in on both',
      now
        ? 'Done here. Use the same account in Maxelle on your phone, under Settings.'
        : 'Sign in above, and with the same account in Maxelle on your phone, under Settings.',
    ],
    [
      'Give both the same sync code',
      state === 'code'
        ? 'Your phone has it: open Settings there, choose Show sync code and type it above.'
        : now
          ? 'If the phone asks for the code, show it here and scan it there.'
          : 'The device you sign in on first makes it. The other one asks for it.',
      now === 2 ? btn('cloud-code', 'Show sync code', {}) : '',
    ],
    [
      'Let the phone approve',
      now === 2
        ? 'Then you can answer from it what waits for you here.'
        : 'Add a phone appears here once this computer syncs.',
      now === 2 ? btn('approve-add', 'Add a phone', {}) : '',
    ],
  ];
  return (
    '<div class="set-panel approve-phones"><div class="set-row"><span class="set-copy"><span class="set-title">Use Maxelle on your phone</span><span class="set-hint">Three steps, once for each phone.</span></span></div><ol class="phone-steps">' +
    steps
      .map(
        ([title, hint, control = ''], at) =>
          `<li class="set-row"${at === now ? ' aria-current="step"' : ''}><span class="phone-step" aria-hidden="true">${at < now ? icon('check') : at + 1}</span><span class="set-copy"><span class="set-title">${title}</span><span class="set-hint">${hint}</span></span>${control}</li>`,
      )
      .join('') +
    '</ol></div>'
  );
}

/** Which phones may answer the cards that wait on this computer. None until the person adds one. */
export function approvalSection(
  phones: readonly ApprovedPhone[],
  state: CloudView['state'],
): string {
  if (state !== 'on' || !phones.length) return phoneSteps(state);
  const rows = phones
    .map(
      ({ id, name, added, ...phone }) =>
        `<div class="set-row"><span class="set-copy"><span class="set-title">${e(name)}</span><span class="set-hint">Added ${new Date(added).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span></span>${btn('approve-remove', 'Take away', { id, className: 'text-button' })}</div>` +
        views
          .map(
            ([view, title, hint]) =>
              `<label class="set-row set-switch"><span class="set-copy"><span class="set-title">${title}</span><span class="set-hint">${hint}</span></span><input type="checkbox" role="switch" class="jx-toggle__control" data-phone-view="${view}" data-id="${id}" aria-label="${title} on ${e(name)}"${phone[view] ? ' checked' : ''}><span class="jx-toggle__track" aria-hidden="true"></span></label>`,
          )
          .join(''),
    )
    .join('');
  return `<div class="set-panel approve-phones"><div class="set-row"><span class="set-copy"><span class="set-title">Approve from your phone</span><span class="set-hint">These phones can send, add, post and allow what waits here. Keep Maxelle open, so it carries out their answers.</span></span>${btn('approve-add', 'Add a phone', {})}</div>${rows}</div>`;
}

export const approvalForm = (): string =>
  `<form class="stack" id="approve-add-form">${field(
    'Name of the phone',
    input({ name: 'name', value: 'My phone', attrs: { required: true, maxlength: 40 } }),
  )}<p class="small muted">This phone will be able to send mail, post and make changes in your services, and start work in the browser or on this computer, with the same cards you see here.</p><div class="actions form-actions"><button type="submit" class="primary">Show the code</button></div></form>`;

export const approvalDialog = (text: string): string =>
  '<div class="cloud-pair"><p>On that phone, open Settings, Approve from this phone, and scan this code.</p>' +
  `<div class="cloud-qr" role="img" aria-label="QR code that lets one phone approve">${renderSVG(text, { ecc: 'M', border: 4 })}</div>` +
  '<details><summary>Enter it manually</summary>' +
  `<p class="cloud-code" translate="no">${e(text)}</p></details>` +
  '<p class="set-hint">It is shown only now. Anyone who scans it, and holds your sync code, can approve.</p></div>';

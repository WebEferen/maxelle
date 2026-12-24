import { renderSVG } from 'uqr';
import { action as btn, escapeText as e, field, input } from '../view-helpers.js';
import type { ApprovedPhone } from '../approvals.js';

/** Which phones may answer the cards that wait on this computer. None until the person adds one. */
export function approvalSection(phones: readonly ApprovedPhone[]): string {
  const rows = phones
    .map(
      ({ id, name, added, cloud }) =>
        `<div class="set-row"><span class="set-copy"><span class="set-title">${e(name)}</span><span class="set-hint">Added ${new Date(added).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span></span>${btn('approve-remove', 'Take away', { id, className: 'text-button' })}</div>` +
        `<div class="set-row"><span class="set-copy"><span class="set-hint">Cloud computer on this phone: ${cloud ? 'it can see and use it' : 'off'}</span></span>${btn('approve-cloud', cloud ? 'Turn off' : 'Turn on', { id, className: 'text-button' })}</div>`,
    )
    .join('');
  return `<div class="set-panel approve-phones"><div class="set-row"><span class="set-copy"><span class="set-title">Approve from your phone</span><span class="set-hint">${
    phones.length
      ? 'These phones can send, add, post and allow what waits here. Keep Maxelle open, so it carries out their answers.'
      : 'Off. Add a phone to answer from it what waits for you here.'
  }</span></span>${btn('approve-add', 'Add a phone', {})}</div>${rows}</div>`;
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

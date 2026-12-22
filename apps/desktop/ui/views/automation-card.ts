import { controlTargets, type Message, type Workspace } from '@maxelle/core';
import { icon } from '@maxelle/design-system';
import { action as btn, escapeText as e } from '../view-helpers.js';
import { daysText } from './automations.js';

/** A schedule an agent set up, right under the reply that did it. */
export function automationCard(state: Workspace, message: Message): string {
  const { automation } = message;
  if (!automation || automation.state === 'undone') return '';
  const { offer, id } = automation;
  const added = automation.state === 'added';
  if (added && !state.automations?.some((item) => item.id === id)) return '';
  const when = `${daysText(offer.days)} at ${offer.time}`;
  const blocked = offer.browser && !controlTargets(state).includes('browser');
  const note = blocked
    ? `<p class="plan-note">It needs the browser, which is switched off. ${btn('control-access', 'Open permissions', { className: 'text-button' })}</p>`
    : '';
  return `<section class="plan-card" data-state="${automation.state}" aria-label="Automation from this reply">
    <ul><li><span class="plan-icon">${icon('automations')}</span>
    <span class="plan-copy"><strong>${e(offer.title)}</strong><small>${e([when, offer.browser ? 'in the browser' : offer.web ? 'uses the web' : ''].filter(Boolean).join(', '))}</small></span></li></ul>${note}
    <div class="plan-foot"><span>${added ? 'Runs while Maxelle is open' : 'Add this automation?'}</span>${
      added
        ? btn('automation-edit', 'Change', { id }) + btn('offer-undo', 'Undo', { id: message.id })
        : btn('offer-accept', 'Add', { id: message.id, className: 'primary' })
    }</div></section>`;
}

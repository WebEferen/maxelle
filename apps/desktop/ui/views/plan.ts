import { escapeText as e, icon } from '@maxelle/design-system';
import { planNames, premium, type Plan } from '../../../../packages/sync/plan.js';
import { act } from './activity.js';

export const planBadge = (plan: Plan): string =>
  `<span class="plan-badge plan-${plan}">${plan === 'premium' ? icon('activity') : ''}${planNames[plan]}</span>`;

/** One quiet line that opens the details. People who have Premium never see it. */
export const premiumRow = (plan: Plan, title: string, hint: string): string =>
  plan === 'premium'
    ? ''
    : `<button type="button" class="plan-row" data-action="premium"><span class="set-copy"><span class="set-title">${e(title)}</span><span class="set-hint">${e(hint)}</span></span>${planBadge('premium')}</button>`;

export const planPanel = (plan: Plan): string =>
  `<div class="set-panel"><div class="set-row"><span class="set-copy"><span class="set-title plan-title">Your plan ${planBadge(plan)}</span><span class="set-hint">${plan === 'premium' ? premium.lead : 'Everything on your own devices, and syncing between them. Free.'}</span></span>${plan === 'premium' ? '' : act('premium', 'See Premium')}</div></div>`;

export const premiumDialog = (): string =>
  `<div class="plan-dialog"><p class="plan-lead">${premium.lead}</p><ul>${premium.points
    .map((point) => `<li>${icon('check')}<span>${e(point)}</span></li>`)
    .join(
      '',
    )}</ul><p class="plan-price">${premium.price}</p><p class="set-hint">${premium.soon}</p><div class="form-actions">${act('close', 'Got it', { variant: 'primary' })}</div></div>`;

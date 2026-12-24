import { escapeText as e, icon } from '@maxelle/design-system';
import {
  creditsText,
  dollar,
  monthlyModels,
  offers,
  planNames,
  premium,
  topUp,
  type Plan,
} from '../../../../packages/sync/plan.js';
import type { CloudView } from '../cloud-sync.js';
import { act } from './activity.js';

export const planBadge = (plan: Plan): string =>
  `<span class="plan-badge plan-${plan}">${plan === 'basic' ? '' : icon('activity')}${planNames[plan]}</span>`;

/** One quiet line that opens the details. People who pay never see it. */
export const premiumRow = (plan: Plan, title: string, hint: string): string =>
  plan !== 'basic'
    ? ''
    : `<button type="button" class="plan-row" data-action="premium"><span class="set-copy"><span class="set-title">${e(title)}</span><span class="set-hint">${e(hint)}</span></span>${planBadge('premium')}</button>`;

const includes: Record<Plan, string> = {
  basic: 'Everything on your own devices, and syncing between them. Free.',
  premium: `${offers.premium.hours} hours of the cloud computer and ${creditsText(monthlyModels.premium)} credits for models a month.`,
  ultimate: `${offers.ultimate.hours} hours of the cloud computer and ${creditsText(monthlyModels.ultimate)} credits for models a month.`,
};

const day = (date: string) =>
  new Date(date).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

export function planPanel({ plan, billing }: Pick<CloudView, 'plan' | 'billing'>): string {
  const facts = [
    billing?.renewsAt ? `Renews on ${day(billing.renewsAt)}.` : '',
    billing?.endsAt ? `Ends on ${day(billing.endsAt)}.` : '',
    billing?.credits ? `Credits left: ${creditsText(billing.credits)}.` : '',
  ]
    .filter(Boolean)
    .join(' ');
  const actions = [
    billing?.subscribed ? '' : act('premium', 'See plans'),
    billing?.open && billing.subscribed ? act('billing-portal', 'Manage') : '',
    billing?.open && plan !== 'basic' ? act('billing-credits', 'Add credits') : '',
  ].join('');
  return (
    `<div class="set-panel"><div class="set-row plan-now"><span class="set-copy"><span class="set-title plan-title">Your plan ${planBadge(plan)}</span>` +
    `<span class="set-hint">${includes[plan]}</span>${facts ? `<span class="set-hint">${e(facts)}</span>` : ''}</span>` +
    `${actions ? `<span class="plan-actions">${actions}</span>` : ''}</div></div>`
  );
}

const columns: { plan: Plan; price: string; points: string[] }[] = [
  {
    plan: 'basic',
    price: 'Free',
    points: [
      'Your agents on your own computer',
      'Syncing between your devices',
      'Your own model or key',
    ],
  },
  {
    plan: 'premium',
    price: `$${offers.premium.usd}`,
    points: [
      `${offers.premium.hours} hours of a cloud computer a month`,
      'Agents keep working while your computer is off',
      `Models included: ${creditsText(monthlyModels.premium)} credits a month, no key needed`,
    ],
  },
  {
    plan: 'ultimate',
    price: `$${offers.ultimate.usd}`,
    points: [
      `${offers.ultimate.hours} hours of a cloud computer a month`,
      'Agents keep working while your computer is off',
      `Models included: ${creditsText(monthlyModels.ultimate)} credits a month, no key needed`,
    ],
  },
];

export function premiumDialog(view: CloudView | undefined): string {
  const billing = view?.billing;
  const open = billing?.open === true;
  const choice = (plan: Plan) => {
    if (view?.plan === plan) return '<p class="set-hint plan-mine">Your plan</p>';
    if (!open || plan === 'basic') return '';
    return act(
      'billing-checkout',
      `${billing.subscribed ? 'Switch to' : 'Choose'} ${planNames[plan]}`,
      { id: plan, variant: 'primary' },
    );
  };
  const note = open
    ? `Prices include tax. Cancel any time. You pay on a Stripe page in your browser. A short answer takes about 1 credit, work on a project a few, and the strong model about ten times as many. $${topUp.usd} adds ${creditsText(topUp.modelsUsd * dollar)} credits.`
    : view && view.state !== 'off'
      ? premium.soon
      : 'To see whether you can buy a plan, sign in under Settings, Account and sync.';
  return (
    `<div class="plan-dialog"><p class="plan-lead">${premium.lead}</p><div class="plan-compare">` +
    columns
      .map(
        ({ plan, price, points }) =>
          `<section class="plan-column"><h3>${planNames[plan]}</h3><p class="plan-price">${price}${plan === 'basic' ? '' : ' <small>a month</small>'}</p><ul>${points
            .map((point) => `<li>${icon('check')}<span>${e(point)}</span></li>`)
            .join('')}</ul>${choice(plan)}</section>`,
      )
      .join('') +
    `</div><p class="set-hint">${note}</p><div class="form-actions">${act('close', open ? 'Close' : 'Got it', { variant: open ? 'ghost' : 'primary' })}</div></div>`
  );
}

export const removeCloudDialog = (): string =>
  '<p>The computer is deleted with everything on it, including the websites it is signed in to. The hours used this month stay counted.</p>' +
  `<div class="form-actions">${act('close', 'Keep it', { variant: 'ghost' })}${act('remote-erase-yes', 'Remove', { variant: 'primary' })}</div>`;

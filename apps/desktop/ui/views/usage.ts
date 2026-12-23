import { usage, type Workspace } from '@maxelle/core';
import { escapeText as e } from '@maxelle/design-system';
import {
  computerHours,
  dollar,
  offers,
  type Billing,
  type Plan,
} from '../../../../packages/sync/plan.js';
import type { AccountLimits } from '../../bridge/platform.js';
import type { Minutes } from '../cloud-sync.js';
import { act, plural } from './activity.js';
import { limitsView } from './limits.js';
import { premiumRow } from './plan.js';

/** What is known about this month. Nothing is shown for what is missing. */
export interface MonthUsage {
  plan: Plan;
  signedIn: boolean;
  billing?: Billing | undefined;
  minutes?: Minutes | undefined;
  /** Of the cloud computer, or -1 before the service said. */
  computerSeconds: number;
  limits?: AccountLimits | undefined;
}

function duration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (!hours) return `${minutes} min`;
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
}

const meter = (used: number, of: number) =>
  `<span class="use-meter" aria-hidden="true"><i style="width:${Math.min(100, (used / of) * 100).toFixed(1)}%"></i></span>`;
const row = (title: string, hint: string, extra = '', action = '') =>
  `<div class="set-row"><span class="set-copy"><span class="set-title">${title}</span><span class="set-hint">${e(hint)}</span>${extra}</span>${action}</div>`;

function computerRow({ plan, signedIn, computerSeconds }: MonthUsage): string {
  const hours = computerHours[plan];
  if (!hours || !signedIn) return '';
  if (computerSeconds < 0) return row('Cloud computer', `${hours} hours a month in your plan.`);
  const used = Math.max(0, hours * 3600 - computerSeconds);
  return row(
    'Cloud computer',
    `${duration(hours * 3600 - used)} left this month. ${duration(used)} of ${hours} h used.`,
    meter(used, hours * 3600),
  );
}

/** A balance has no upper end, so it has no meter. */
function creditRow({ plan, billing }: MonthUsage): string {
  const sells = billing?.open === true && plan !== 'basic';
  if (!billing || (!billing.credits && !sells)) return '';
  const monthly =
    plan === 'ultimate' ? ` Ultimate adds $${offers.ultimate.modelsUsd} a month.` : '';
  return row(
    'Model credits',
    `$${(billing.credits / dollar).toFixed(2)} left.${monthly}`,
    '',
    sells ? act('billing-credits', 'Add credits') : '',
  );
}

export function monthSection(month: MonthUsage, now = new Date()): string {
  const { minutes } = month;
  const limits = limitsView(month.limits, now);
  const rows =
    computerRow(month) +
    (minutes
      ? row(
          'Call and meeting minutes',
          `${minutes.used} of ${minutes.included} used`,
          meter(minutes.used, minutes.included),
        )
      : '') +
    creditRow(month) +
    (limits ? `<div class="set-form"><p class="set-title">ChatGPT plan</p>${limits}</div>` : '');
  return (
    (rows
      ? `<section aria-labelledby="usage-month"><h3 id="usage-month">This month</h3><div class="set-panel">${rows}</div></section>`
      : '') +
    premiumRow(
      month.plan,
      'Want them to work while this computer is off?',
      'Premium adds a computer in the cloud.',
    )
  );
}

/** One square per day, like a wall of small windows. */
export function daysSection(state: Workspace, now: Date): string {
  const { weeks, messages, answers, automations, activeDays, busiest } = usage(state, now);
  const dayText = (date: string) =>
    new Date(date + 'T12:00').toLocaleDateString('en-US', {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    });
  const summary = activeDays
    ? `${plural(messages, 'message')} from you, ${plural(answers, 'answer')} and ${plural(automations, 'automation run')} on ${plural(activeDays, 'day')} in the last ${weeks.length} weeks.${busiest ? ` The busiest was ${dayText(busiest.date)}.` : ''}`
    : 'Days when you talk to your agents light up here.';
  const cells = weeks
    .flat()
    .map(
      (day) =>
        `<i data-level="${day.level}" title="${e(`${dayText(day.date)}: ${day.total ? `${plural(day.messages, 'message')}, ${plural(day.answers, 'answer')}` : 'nothing'}`)}"></i>`,
    )
    .join('');
  return (
    '<section aria-labelledby="usage-days"><h3 id="usage-days">Your days with Maxelle</h3><div class="set-panel set-days">' +
    `<div class="usage-tiles" role="img" aria-label="${e(summary)}">${cells}</div>` +
    `<div class="usage-foot"><p>${e(summary)}</p><span class="usage-key" aria-hidden="true">Less${[0, 1, 2, 3, 4].map((level) => `<i data-level="${level}"></i>`).join('')}More</span></div></div></section>`
  );
}

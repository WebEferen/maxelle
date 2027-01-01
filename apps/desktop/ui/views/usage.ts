import { usage, type Workspace } from '@maxelle/core';
import { escapeText as e } from '@maxelle/design-system';
import {
  computerHours,
  creditsText,
  type Billing,
  type Minutes,
  type Plan,
} from '../../../../packages/sync/plan.js';
import type { AccountLimits } from '../../bridge/platform.js';
import { act, plural } from './activity.js';
import { limitsView, meter } from './limits.js';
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
  /** Of synced documents, in bytes. Space is 0 before a pass said. */
  documents?: { used: number; space: number } | undefined;
}

const size = (bytes: number) =>
  bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(1)} GB`
    : `${Math.ceil(bytes / 1024 ** 2)} MB`;

function documentRow({ documents }: MonthUsage): string {
  if (!documents?.space) return '';
  const { used, space } = documents;
  return row(
    'Synced documents',
    `${size(used)} of ${size(space)} used.${warning(used, space)} One document on this computer can be up to 20 MB.`,
    meter(used, space),
  );
}

function duration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (!hours) return `${minutes} min`;
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
}

/** A word at four fifths of what there is, and another at the end. */
const warning = (used: number, of: number) =>
  used >= of ? ' All used up.' : used >= of * 0.8 ? ' Almost used up.' : '';

const row = (title: string, hint: string, extra = '', action = '') =>
  `<div class="set-row"><span class="set-copy"><span class="set-title">${title}</span><span class="set-hint">${e(hint)}</span>${extra}</span>${action}</div>`;

function computerRow({ plan, signedIn, computerSeconds }: MonthUsage): string {
  const hours = computerHours[plan];
  if (!hours || !signedIn) return '';
  if (computerSeconds < 0) return row('Cloud computer', `${hours} hours a month in your plan.`);
  const used = Math.max(0, hours * 3600 - computerSeconds);
  return row(
    'Cloud computer',
    `${duration(hours * 3600 - used)} left this month. ${duration(used)} of ${hours} h used.${warning(used, hours * 3600)}`,
    meter(used, hours * 3600),
  );
}

/** Models of the plan. */
function quotaRow({ billing }: MonthUsage, now: Date): string {
  const quota = billing?.quota;
  if (!quota) return '';
  const used = quota.of - quota.left;
  const next = new Date(now.getFullYear(), now.getUTCMonth() + 1, 1).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
  });
  const spare = !quota.left && billing.credits ? ' Your extra credits are used now.' : '';
  return row(
    'Plan credits',
    `${creditsText(quota.left)} of ${creditsText(quota.of)} left for models. New on ${next}.${warning(used, quota.of)}${spare}`,
    meter(used, quota.of),
  );
}

/** Bought ones. A balance has no upper end, so it has no meter. */
function creditRow({ plan, billing }: MonthUsage): string {
  if (!billing) return '';
  const sells = billing.open && plan !== 'basic';
  const credits = Math.max(0, billing.credits - (billing.quota?.left ?? 0));
  if (!credits && !sells) return '';
  return row(
    'Extra credits',
    `${creditsText(credits)} left. Used after your plan credits, and they stay when the month ends.`,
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
          `${minutes.used} of ${minutes.included} used${warning(minutes.used, minutes.included)}`,
          meter(minutes.used, minutes.included),
        )
      : '') +
    quotaRow(month, now) +
    creditRow(month) +
    documentRow(month) +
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
  // One for all the squares: making it for each took 50 ms.
  const format = new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
  const dayText = (date: string) => format.format(new Date(date + 'T12:00'));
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

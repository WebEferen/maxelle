import { escapeText as e } from '@maxelle/design-system';
import type { AccountLimits } from '../../bridge/platform.js';
import { relativeTime } from '../relative-time.js';

function nameOf(minutes: number): string {
  if (minutes === 7 * 1440) return 'Weekly limit';
  if (minutes === 1440) return 'Daily limit';
  if (minutes >= 1440) return `${Math.round(minutes / 1440)}-day limit`;
  return minutes >= 60 ? `${Math.round(minutes / 60)}-hour limit` : 'Plan limit';
}

export const meter = (used: number, of: number) =>
  `<span class="use-meter" aria-hidden="true"><i style="width:${Math.min(100, (used / of) * 100).toFixed(1)}%"></i></span>`;

/** How much of the plan is used and when it starts over. Empty when the plan does not say. */
export function limitsView(limits: AccountLimits | undefined, now = new Date()): string {
  if (!limits) return '';
  const rows = limits.windows.map(
    ({ used, minutes, resetsAt }) =>
      `<div class="plan-limit"><p><strong>${nameOf(minutes)}${used >= 100 ? ' reached' : ''}</strong><span>${used}% used</span></p>` +
      meter(used, 100) +
      (resetsAt ? `<p>Resets ${e(relativeTime(resetsAt, now))}</p>` : '') +
      '</div>',
  );
  return `<div class="plan-limits">${rows.join('')}</div>`;
}

/** One line for an account that is not in use now. Empty while it can still answer. */
export function reachedLine(limits: AccountLimits | undefined, now = new Date()): string {
  const full = limits?.windows.find(({ used }) => used >= 100);
  if (!full) return '';
  return `${nameOf(full.minutes)} reached${full.resetsAt ? ', resets ' + e(relativeTime(full.resetsAt, now)) : ''}`;
}

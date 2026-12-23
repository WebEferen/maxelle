import { escapeText as e } from '@maxelle/design-system';
import type { AccountLimits } from '../../bridge/platform.js';
import { relativeTime } from '../relative-time.js';

const dots = 40;

function nameOf(minutes: number): string {
  if (minutes === 7 * 1440) return 'Weekly limit';
  if (minutes === 1440) return 'Daily limit';
  if (minutes >= 1440) return `${Math.round(minutes / 1440)}-day limit`;
  return minutes >= 60 ? `${Math.round(minutes / 60)}-hour limit` : 'Plan limit';
}

/** How much of the plan is used and when it starts over. Empty when the plan does not say. */
export function limitsView(limits: AccountLimits | undefined, now = new Date()): string {
  if (!limits) return '';
  const rows = limits.windows.map(({ used, minutes, resetsAt }) => {
    const lit = used ? Math.max(1, Math.round((used / 100) * dots)) : 0;
    return (
      `<div class="plan-limit"><p><strong>${nameOf(minutes)}${used >= 100 ? ' reached' : ''}</strong><span>${used}% used</span></p>` +
      `<div class="plan-dots" aria-hidden="true">${'<i class="on"></i>'.repeat(lit)}${'<i></i>'.repeat(dots - lit)}</div>` +
      (resetsAt ? `<p>Resets ${e(relativeTime(resetsAt, now))}</p>` : '') +
      '</div>'
    );
  });
  return `<div class="plan-limits">${rows.join('')}</div>`;
}

/** One line for an account that is not in use now. Empty while it can still answer. */
export function reachedLine(limits: AccountLimits | undefined, now = new Date()): string {
  const full = limits?.windows.find(({ used }) => used >= 100);
  if (!full) return '';
  return `${nameOf(full.minutes)} reached${full.resetsAt ? ', resets ' + e(relativeTime(full.resetsAt, now)) : ''}`;
}

import {
  computerHours,
  creditsText,
  type Billing,
  type Plan,
} from '../../../../packages/sync/plan.js';

/** What the service says this account has used. Only read, nothing is sold on a phone. */
export interface AccountUsage {
  plan: Plan;
  billing?: Billing | undefined;
  /** Of the cloud computer, or nothing when the service did not say. */
  computerSeconds?: number | undefined;
  /** Bytes of the copy of documents, and how many the plan holds. */
  documents?: { used: number; space: number } | undefined;
}
export interface UsageTile {
  title: string;
  value: string;
  note: string;
}

const day = (date: Date) => date.toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
export function duration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (!hours) return `${minutes} min`;
  return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
}

const size = (bytes: number) =>
  bytes < 1e9 / 2 ? `${Math.ceil(bytes / 2 ** 20)} MB` : `${+(bytes / 2 ** 30).toFixed(1)} GB`;

export function usageTiles({ plan, billing, computerSeconds, documents }: AccountUsage, now: Date) {
  // Hours and minutes count by calendar month, in UTC.
  const month = `New on ${day(new Date(now.getFullYear(), now.getUTCMonth() + 1, 1))}`;
  const tiles: UsageTile[] = [];
  const hours = computerHours[plan];
  if (hours)
    tiles.push({
      title: 'Cloud computer',
      value: computerSeconds === undefined ? `${hours} h` : `${duration(computerSeconds)} left`,
      note: computerSeconds === undefined ? 'A month in your plan' : `Of ${hours} h. ${month}`,
    });
  if (billing?.minutes)
    tiles.push({
      title: 'Call and meeting minutes',
      value: `${Math.max(0, billing.minutes.included - billing.minutes.used)} left`,
      note: `Of ${billing.minutes.included}. ${month}`,
    });
  const quota = billing?.quota;
  if (quota)
    tiles.push({
      title: 'Plan credits',
      value: `${creditsText(quota.left)} left`,
      note: `Of ${creditsText(quota.of)}. ${month}`,
    });
  const credits = Math.max(0, (billing?.credits ?? 0) - (quota?.left ?? 0));
  if (credits)
    tiles.push({
      title: 'Extra credits',
      value: `${creditsText(credits)} left`,
      note: 'Used after your plan credits',
    });
  if (documents)
    tiles.push({
      title: 'Space for documents',
      value: `${size(Math.max(0, documents.space - documents.used))} left`,
      note: `${size(documents.used)} of ${size(documents.space)} used`,
    });
  return tiles;
}

export function planDates(billing: Billing | undefined): string {
  const at = billing?.endsAt ?? billing?.renewsAt;
  if (!at) return '';
  return `Your plan ${billing?.endsAt ? 'ends' : 'renews'} on ${day(new Date(at))}.`;
}

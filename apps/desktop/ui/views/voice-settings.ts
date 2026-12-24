import { escapeText as e, field, select } from '@maxelle/design-system';
import { minutesTopUp, type Billing, type Plan } from '../../../../packages/sync/plan.js';
import { act } from './activity.js';

export type VoiceChoice = 'local' | 'maxelle';

export interface VoiceSetting {
  choice: VoiceChoice;
  signedIn: boolean;
  plan: Plan;
  billing: Billing | undefined;
}

/** Minutes of the plan renew with the calendar month, in UTC. */
const renews = (now: Date): string =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1)).toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });

export function voiceSection(
  { choice, signedIn, plan, billing }: VoiceSetting,
  now = new Date(),
): string {
  const minutes = signedIn ? billing?.minutes : undefined;
  const left = minutes ? Math.max(0, minutes.included - minutes.used) : 0;
  const about = minutes
    ? `${left} of ${minutes.included} minutes of Maxelle voice left. Your plan’s minutes renew on ${renews(now)}.`
    : signedIn && plan !== 'basic'
      ? 'Maxelle voice is not open yet.'
      : 'Maxelle voice comes with Premium and Ultimate.';
  return (
    '<div class="set-panel"><div class="set-form">' +
    field(
      'Voice in calls',
      select({
        options: [
          { value: 'local', label: 'Local: free, on this computer' },
          ...(minutes ? [{ value: 'maxelle', label: 'Maxelle voice (minutes)' }] : []),
        ],
        value: minutes ? choice : 'local',
        attrs: { id: 'call-voice' },
      }),
    ) +
    `<p class="set-hint">${e(about)}</p>` +
    (minutes
      ? '<p class="set-hint">With Maxelle voice the sound goes to Google while the call lasts. Maxelle does not record or keep it. When minutes or the connection run out, the call goes on with the local voice.</p>'
      : '') +
    (minutes && billing?.open
      ? act('billing-minutes', `Add ${minutesTopUp.minutes} minutes ($${minutesTopUp.usd})`)
      : '') +
    '</div></div>'
  );
}

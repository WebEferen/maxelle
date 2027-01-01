import type { SystemPermissions } from '@maxelle/desktop-platform';
import { escapeText as e, icon } from '@maxelle/design-system';
import { act } from './activity.js';
import { switchRow } from './switches.js';
import { premiumRow } from './plan.js';
import type { Plan } from '../../../../packages/sync/plan.js';

const uses: Record<string, readonly [string, string]> = {
  accessibility: ['Accessibility', 'Lets agents read and press buttons in other apps.'],
  screen: ['Screen Recording', 'Only for things without text, such as maps and charts.'],
  microphone: ['Microphone', 'For dictating messages.'],
  speech: ['Speech recognition', 'Turns dictation into text on this Mac.'],
  notifications: ['Notifications', 'For replies, reminders and suggestions.'],
};

export interface AccessChoices {
  browser: boolean;
  computer: boolean;
  /** Only where the plan can matter. */
  cloud?: { plan: Plan; on: boolean };
}

export function controlSwitches(
  prefix: string,
  choices: AccessChoices,
  system: SystemPermissions,
): string {
  const missing =
    choices.computer &&
    system.permissions.some((entry) => entry.id === 'accessibility' && entry.state !== 'granted');
  return (
    '<div class="set-panel">' +
    switchRow(
      prefix + 'browser',
      'Use a browser for me',
      'Works in the browser inside Maxelle, where you can watch. You start each task, and it asks before it buys, sends or deletes.',
      choices.browser,
    ) +
    switchRow(
      prefix + 'computer',
      'Use the apps on this computer',
      missing
        ? 'Needs Accessibility access, below. Press Escape at any time to stop.'
        : 'Same rules. Press Escape at any time to stop. Password managers and terminals stay off limits.',
      choices.computer,
    ) +
    (choices.cloud && choices.cloud.plan !== 'basic'
      ? switchRow(
          prefix + 'cloud',
          'Use the cloud computer',
          'A browser in the cloud that stays signed in. Watch it, stop it or take over. Same rules.',
          choices.cloud.on,
        )
      : '') +
    (choices.cloud
      ? premiumRow(
          choices.cloud.plan,
          'Cloud computer',
          'Agents get a browser of their own in the cloud.',
        )
      : '') +
    '</div>'
  );
}

/** Not a permission of this computer: it says what the phone sends over. */
function placesRow(places: number, syncing: boolean): string {
  const state = !syncing
    ? 'Syncing is off'
    : places
      ? `On, ${places} ${places === 1 ? 'place' : 'places'}`
      : 'Set up on your phone';
  return `<li class="set-row"><span class="set-copy"><span class="set-title">Places from your phone</span><span class="set-hint">Places you name on your phone show up here with your tasks and events. This computer gets their names, not where they are. It does not ask for your location.</span></span><span class="set-hint">${state}</span></li>`;
}

/** The real state of each system permission, with a way to change it. */
export function systemAccess(
  system: SystemPermissions,
  places: number,
  syncing: boolean,
  here = false,
): string {
  const phone = placesRow(places, syncing);
  const known = system.permissions.filter((entry) => uses[entry.id]);
  if (!known.length) {
    // The browser preview has no host. Linux reports no system permissions of its own.
    const lead = here
      ? 'No additional system permissions are required on this computer.'
      : 'System permissions show up here in the desktop app.';
    return `<p class="set-lead access-list">${lead}</p><ul class="set-panel" aria-label="From your phone">${phone}</ul>`;
  }
  const rows = known
    .map(({ id, state }) => {
      const [title, use] = uses[id];
      const control =
        state === 'granted'
          ? `<span class="access-on">${icon('check')}Allowed</span>`
          : act(
              state === 'denied' ? 'access-open' : 'access-allow',
              state === 'denied' ? 'Open settings' : 'Allow',
              {
                id,
                aria: `${state === 'denied' ? 'Open system settings for' : 'Allow'} ${title}`,
              },
            );
      return `<li class="set-row" data-state="${e(state)}"><span class="set-copy"><span class="set-title">${title}</span><span class="set-hint">${use}</span></span>${control}</li>`;
    })
    .join('');
  // macOS may count these two only after a restart, or for the copy of the app it was given to.
  const stuck = known.some(
    ({ id, state }) => (id === 'accessibility' || id === 'screen') && state !== 'granted',
  );
  const help = stuck
    ? `<div class="access-help"><p class="set-hint">Turned it on in System Settings and still see Allow? Reopen Maxelle. If that does not help, remove Maxelle from the list there with the minus button, then choose Allow again.</p>${act('access-reopen', 'Reopen Maxelle')}</div>`
    : '';
  if (known.some(({ id }) => id === 'notifications'))
    return `<ul class="set-panel access-list" aria-label="System permissions">${rows}${phone}</ul>${help}`;
  return (
    `<ul class="set-panel access-list" aria-label="System permissions">${rows}` +
    `<li class="set-row"><span class="set-copy"><span class="set-title">Notifications</span><span class="set-hint">For reminders. The system decides how they look.</span></span>${act('access-open', 'Open settings', { id: 'notifications', aria: 'Open system settings for Notifications' })}</li>${phone}</ul>`
  );
}

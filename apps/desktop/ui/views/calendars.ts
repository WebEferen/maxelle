import type { OutsideEvent, Workspace } from '@maxelle/core';
import { action as btn, escapeText as e } from '@maxelle/design-system';
import type { CalendarSync } from '../calendar-sync.js';
import { prettyDate } from '../view-helpers.js';
import { switchRow } from './switches.js';

export const outsideWhen = ({ date, start, end, allDay }: OutsideEvent) =>
  prettyDate(date, { weekday: 'long', day: 'numeric', month: 'long' }) +
  (allDay ? ', all day' : `, ${start} to ${end}`);

export function outsideDialog(event: OutsideEvent): string {
  const line = (label: string, value = '') =>
    value ? `<div><dt>${label}</dt><dd>${e(value)}</dd></div>` : '';
  return `<div class="stack outside-detail"><dl>${line('When', outsideWhen(event))}${line('Calendar', event.calendar)}${line('Where', event.place)}</dl>${event.link ? `<div class="actions">${btn('cal-join', 'Join', { id: event.id, className: 'primary' })}</div>` : ''}</div>`;
}

export function calendarsDialog(state: Workspace, sync: CalendarSync, mac: boolean): string {
  const on = state.calendars ?? {};
  const connect = (title: string, service: string) =>
    `<div class="set-row"><span class="set-copy"><span class="set-title">${title}</span><span class="set-hint">Connect it first.</span></span>${btn('cal-connect', 'Connect', { id: service, aria: `Connect ${title}` })}</div>`;
  const apple = !mac
    ? ''
    : sync.connected.has('apple-calendar')
      ? switchRow(
          'calendar:apple',
          'Show Apple Calendar',
          'Events of the calendars on this Mac. Agents can read them.',
          !!on.apple,
        ) +
        switchRow(
          'calendar:write',
          'Also add my events to Apple Calendar',
          'Changes and removes only what Maxelle added.',
          !!on.write,
        )
      : connect('Apple Calendar', 'apple-calendar');
  const google = sync.connected.has('google-calendar')
    ? switchRow(
        'calendar:google',
        'Show Google Calendar',
        'Events of your main calendar. Agents can read them.',
        !!on.google,
      )
    : connect('Google Calendar', 'google-calendar');
  return `<div class="calendar-switches">${apple}${google}<p id="calendar-problem" class="plan-problem" role="status">${e(sync.problem)}</p></div>`;
}

import {
  goesOf,
  unmarkedComing,
  type GoesService,
  type OutsideEvent,
  type Workspace,
} from '@maxelle/core';
import { action as btn, escapeText as e } from '@maxelle/design-system';
import type { CalendarSync, Theirs } from '../calendar-sync.js';
import { dateKey, prettyDate } from '../view-helpers.js';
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
          'New events also go to Apple Calendar',
          'Coming events already here go too. Maxelle changes only what it added.',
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
  const coming = unmarkedComing(state, 'google', dateKey()).length;
  const toGoogle = !sync.connected.has('google-calendar')
    ? ''
    : switchRow(
        'calendar:toGoogle',
        'New events also go to Google Calendar',
        'Events made on this computer from now on. Google may ask you first.',
        !!on.toGoogle,
      ) +
      (coming
        ? btn(
            'cal-coming',
            `Add the ${coming === 1 ? 'coming event' : coming + ' coming events'} too`,
            {
              className: 'studio-text',
            },
          )
        : '');
  return `<div class="calendar-switches">${apple}${google}${toGoogle}<p id="calendar-problem" class="plan-problem" role="status">${e(sync.problem)}</p></div>`;
}

export interface AlsoIn {
  /** Connected calendars an event can go to. */
  services: GoesService[];
  /** Copies the person changed in their calendar. */
  changed: Record<GoesService, ReadonlyMap<string, Theirs>>;
}
const calendarNames = { apple: 'Apple Calendar', google: 'Google Calendar' };

/** Where an event goes besides Maxelle, in its editor. */
export function alsoIn(state: Workspace, id: string, { services, changed }: AlsoIn): string {
  if (!services.length)
    return `<div class="also-in">${btn('cal-connect', 'Connect a calendar', { className: 'studio-text' })}</div>`;
  const goes = id ? goesOf(state, id) : undefined;
  const checked = {
    apple: goes?.apple ?? !!state.calendars?.write,
    google: id ? !!goes?.google : !!state.calendars?.toGoogle,
  };
  const rows = services
    .map(
      (one) =>
        `<label class="set-row set-switch"><span class="set-copy"><span class="set-title">${calendarNames[one]}</span></span><input type="checkbox" role="switch" class="jx-toggle__control" name="goes-${one}"${checked[one] ? ' checked' : ''}><span class="jx-toggle__track" aria-hidden="true"></span></label>`,
    )
    .join('');
  const theirs = services
    .flatMap((one) => {
      const found = changed[one].get(id);
      return found
        ? [
            `<div class="also-changed"><p>Changed in ${calendarNames[one]}: ${e(found.title)}, ${e(outsideWhen({ ...found, id, calendar: '' }))}</p>${btn('cal-use', 'Use that', { id: `${one}:${id}` })}${btn('cal-keep', 'Keep mine', { id: `${one}:${id}` })}</div>`,
          ]
        : [];
    })
    .join('');
  const line = (name: string, text: string) => `<span data-state="${name}">${text}</span>`;
  return `<fieldset class="also-in"><legend>Also in</legend>${rows}<p class="also-state">${line('none', 'Only in Maxelle.')}${line('apple', 'Changes follow to Apple Calendar.')}${line('google', 'Changes follow to Google Calendar.')}${line('both', 'Changes follow to Apple Calendar and Google Calendar.')}</p>${theirs}</fieldset>`;
}

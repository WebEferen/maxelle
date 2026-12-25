/** The calendars of the phone. Access is asked for only through `request`. */
import * as Calendar from 'expo-calendar';
import { Linking, Platform } from 'react-native';
import type { GoesService } from '@maxelle/core';
import type { CalendarEntry, PhoneCalendar, Target } from '../logic/copies';

const android = Platform.OS === 'android';

/**
 * On Android the type of the account says who it is. iOS does not say, so a Google account counts
 * when its account or calendar name shows it, as it does unless the person renamed it.
 */
function serviceOf(calendar: Calendar.ExpoCalendar): GoesService | undefined {
  const { type = '', name = '' } = calendar.source ?? {};
  if (android) return type === 'com.google' ? 'google' : undefined;
  if (type === 'local' || (type === 'caldav' && /icloud/i.test(name))) return 'apple';
  return type === 'caldav' && /g(oogle)?mail|google/i.test(`${name} ${calendar.title}`)
    ? 'google'
    : undefined;
}

const status = ({ granted, canAskAgain }: Calendar.PermissionResponse) =>
  granted ? 'granted' : canAskAgain ? 'undetermined' : 'denied';

const entry = (event: Calendar.ExpoCalendarEvent): CalendarEntry => ({
  title: event.title,
  start: new Date(event.startDate),
  end: new Date(event.endDate),
});
const find = (ref: string) => Calendar.ExpoCalendarEvent.get(ref).catch(() => undefined);

export const calendar: PhoneCalendar | undefined = {
  possible: android ? ['google'] : ['apple', 'google'],
  permission: async () => status(await Calendar.getCalendarPermissions()),
  request: async () => status(await Calendar.requestCalendarPermissions()),
  async targets() {
    const writable = (await Calendar.getCalendars(Calendar.EntityTypes.EVENT)).filter(
      (one) => one.allowsModifications,
    );
    let usual = '';
    if (!android)
      try {
        usual = Calendar.getDefaultCalendarSync().id;
      } catch {
        // The first calendar of the account then.
      }
    const found: Partial<Record<GoesService, Target>> = {};
    for (const service of ['apple', 'google'] as const) {
      const own = writable.filter((one) => serviceOf(one) === service);
      const main =
        own.find((one) => one.id === usual) ?? own.find((one) => one.isPrimary) ?? own[0];
      if (main) found[service] = { id: main.id, all: own.map((one) => one.id) };
    }
    return found;
  },
  list: async (calendars, from, to) => (await Calendar.listEvents(calendars, from, to)).map(entry),
  async get(ref) {
    const event = await find(ref);
    return event && entry(event);
  },
  async create(id, { title, start, end }) {
    const target = await Calendar.ExpoCalendar.get(id);
    return (await target.createEvent({ title, startDate: start, endDate: end })).id;
  },
  async update(ref, { title, start, end }) {
    await (await find(ref))?.update({ title, startDate: start, endDate: end });
  },
  async remove(ref) {
    await (await find(ref))?.delete();
  },
  openSettings: () => Linking.openSettings(),
};

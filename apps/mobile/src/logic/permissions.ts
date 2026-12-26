import type { IconName } from '../../../../packages/design-system/icons.js';

/** `ask` is not decided yet, so the system may still be asked. */
export type Access = 'on' | 'off' | 'ask';

export interface Permission {
  id: string;
  icon: IconName;
  title: string;
  use: string;
  read(): Promise<Access>;
  /** Puts the system's question, after a touch by the person only. */
  ask(): Promise<boolean>;
}

interface Parts {
  system: 'ios' | 'android' | 'web';
  notifications?:
    | {
        access(): Promise<Access>;
        on(): boolean;
        turnOn(): Promise<void>;
      }
    | undefined;
  location: { access(): Promise<Access>; ask(): Promise<boolean> };
  calendar?: { access(): Promise<Access>; ask(): Promise<boolean> } | undefined;
  microphone?: { access(): Promise<Access>; ask(): Promise<boolean> } | undefined;
}

/** The one list behind the introduction and Settings. */
export function permissionList({ system, notifications, location, calendar, microphone }: Parts) {
  const list: Permission[] = [];
  if (notifications)
    list.push({
      id: 'notifications',
      icon: 'bell',
      title: 'Notifications',
      use: 'Reminders, and a note when something waits for your answer.',
      async read() {
        const access = await notifications.access();
        return access === 'on' && !notifications.on() ? 'ask' : access;
      },
      ask: () =>
        notifications.turnOn().then(
          () => true,
          () => false,
        ),
    });
  // Android cannot remind at a place yet, so it has nothing to ask for up front.
  if (system === 'ios')
    list.push({
      id: 'location',
      icon: 'pin',
      title: 'Location',
      use: 'To save a place when you ask, remind you when you get there and find places near you. Maxelle keeps no record of where you go.',
      read: location.access,
      ask: location.ask,
    });
  if (calendar)
    list.push({
      id: 'calendar',
      icon: 'calendar',
      title: 'Calendar',
      use: 'To add the events you choose to your own calendars. It changes only the events it added.',
      read: calendar.access,
      ask: calendar.ask,
    });
  if (microphone)
    list.push({
      id: 'microphone',
      icon: 'mic',
      title: 'Microphone',
      use: 'To write down what you dictate. Speech becomes text on this phone.',
      read: microphone.access,
      ask: microphone.ask,
    });
  return list;
}

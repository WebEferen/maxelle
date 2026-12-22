import * as Notifications from 'expo-notifications';
import { Platform as System } from 'react-native';
import type { Notifier } from './services';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

/** Android fixes a channel's lock screen setting when it is made, so each choice has its own. */
async function channel(hidden: boolean): Promise<string> {
  const id = hidden ? 'reminders-hidden' : 'reminders';
  if (System.OS === 'android')
    await Notifications.setNotificationChannelAsync(id, {
      name: hidden ? 'Reminders without titles' : 'Reminders',
      importance: Notifications.AndroidImportance.HIGH,
      lockscreenVisibility: hidden
        ? Notifications.AndroidNotificationVisibility.PRIVATE
        : Notifications.AndroidNotificationVisibility.PUBLIC,
    });
  return id;
}

const granted = (status: Notifications.NotificationPermissionsStatus) =>
  status.granted || status.ios?.status === Notifications.IosAuthorizationStatus.PROVISIONAL;

export const notifier: Notifier = {
  available: true,
  async allow() {
    await channel(false);
    if (granted(await Notifications.getPermissionsAsync())) return true;
    return granted(await Notifications.requestPermissionsAsync());
  },
  async replace(alarms, hideTitles) {
    await Notifications.cancelAllScheduledNotificationsAsync();
    if (!alarms.length || !granted(await Notifications.getPermissionsAsync())) return;
    const channelId = await channel(hideTitles);
    for (const alarm of alarms)
      await Notifications.scheduleNotificationAsync({
        identifier: alarm.id,
        content: {
          title: alarm.title,
          body: alarm.body,
          data: { kind: alarm.kind, recordId: alarm.recordId },
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DATE,
          date: alarm.at,
          channelId,
        },
      });
  },
};

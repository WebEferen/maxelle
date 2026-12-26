import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { AppState, Platform as System } from 'react-native';
import type { Notifier } from './services';

Notifications.setNotificationHandler({
  handleNotification: async ({ request }) => {
    // While the app is on screen it tells of its own news, so a push about it would ring twice.
    const show = !(request.content.data?.notice && AppState.currentState === 'active');
    return {
      shouldShowBanner: show,
      shouldShowList: show,
      shouldPlaySound: show,
      shouldSetBadge: false,
    };
  },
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

async function expoToken(
  device?: Notifications.DevicePushToken,
  quiet = false,
): Promise<string | undefined> {
  try {
    if (!quiet && !granted(await Notifications.getPermissionsAsync())) return undefined;
    await channel(false);
    const projectId = Constants.expoConfig?.extra?.eas?.projectId as string | undefined;
    if (!projectId) return undefined;
    const options = { projectId, ...(device ? { devicePushToken: device } : {}) };
    return (await Notifications.getExpoPushTokenAsync(options)).data;
  } catch {
    // Expo Go and simulators have no push. Planned reminders work without it.
    return undefined;
  }
}

export const notifier: Notifier = {
  available: true,
  async allow() {
    await channel(false);
    if (granted(await Notifications.getPermissionsAsync())) return true;
    return granted(await Notifications.requestPermissionsAsync());
  },
  pushToken: (quiet) => expoToken(undefined, quiet),
  async stopPushes() {
    await Notifications.unregisterForNotificationsAsync().catch(() => {});
  },
  onPushToken(listener) {
    // With the token handed over, asking for the address does not report a new one again.
    Notifications.addPushTokenListener((device) => {
      void expoToken(device, true).then((token) => token && listener(token));
    });
  },
  async show({ id, title, body, kind, roomId }) {
    if (!granted(await Notifications.getPermissionsAsync())) return;
    const channelId = await channel(false);
    await Notifications.scheduleNotificationAsync({
      identifier: id,
      content: { title, body, data: { kind, recordId: roomId } },
      // Right away. Android needs the channel named to be heard.
      trigger: System.OS === 'android' ? { channelId } : null,
    });
  },
  async replace(alarms, hideTitles) {
    // Reminders of places are planned apart and must survive this.
    for (const { identifier } of await Notifications.getAllScheduledNotificationsAsync())
      if (!identifier.startsWith('place:'))
        await Notifications.cancelScheduledNotificationAsync(identifier);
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

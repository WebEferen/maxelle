import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { readWake } from '../logic/wake';
import { services } from './app';

const name = 'maxelle.wake';
/** iOS stops an app that takes more than 30 seconds and wakes it less often afterwards. */
const longestMs = 25_000;

TaskManager.defineTask<Notifications.NotificationTaskPayload>(name, async ({ data }) => {
  const wake = readWake(data);
  if (!wake) return Notifications.BackgroundNotificationTaskResult.NoData;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), longestMs);
  });
  const news = await Promise.race([services.wokenUp(wake.over).catch(() => false), late]);
  clearTimeout(timer);
  return news
    ? Notifications.BackgroundNotificationTaskResult.NewData
    : Notifications.BackgroundNotificationTaskResult.NoData;
});

// Expo Go cannot be woken. The app catches up when it is opened, as before.
Notifications.registerTaskAsync(name).catch(() => {});

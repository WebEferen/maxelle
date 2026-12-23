import { setSettings } from '@maxelle/core';
import { fakePlatform, used } from './fake';

const settle = () => jest.advanceTimersByTimeAsync(50);
const on = () => setSettings(used(), { notifications: true });
const signedIn = async () => {
  const phone = fakePlatform({ workspace: on() });
  jest.spyOn(phone.services.account, 'status').mockResolvedValue({
    state: 'on',
    label: '',
    error: '',
    keys: true,
    plan: 'basic',
  });
  const register = jest.spyOn(phone.services.account, 'register').mockResolvedValue();
  const { notifier } = phone.platform;
  return { ...phone, register, notifier };
};

beforeEach(() => jest.useFakeTimers());

test('registers for pushes and gives them up with the reminders', async () => {
  const phone = await signedIn();
  jest.mocked(phone.notifier.pushToken).mockResolvedValue('ExponentPushToken[a]');
  await phone.services.start();
  await settle();
  expect(phone.register).toHaveBeenCalledWith('ExponentPushToken[a]', []);
  await phone.services.setReminders(false);
  await settle();
  expect(phone.notifier.stopPushes).toHaveBeenCalledTimes(1);
});

test('without push, as in Expo Go, the reminders are still planned', async () => {
  const phone = await signedIn();
  await phone.services.start();
  await settle();
  expect(phone.alarms).toHaveLength(1);
  expect(phone.register).not.toHaveBeenCalled();
  expect(phone.notifier.stopPushes).not.toHaveBeenCalled();
});

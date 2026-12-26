import { addMessage, setSettings } from '@maxelle/core';
import { readWake } from '../src/logic/wake';
import { createServices } from '../src/services/services';
import { fakePlatform, sample, used } from './fake';

const settle = () => jest.advanceTimersByTimeAsync(50);
const on = () => setSettings(used(), { notifications: true });
const signedInStatus = {
  state: 'on' as const,
  label: '',
  error: '',
  keys: true,
  plan: 'basic' as const,
};
const signedIn = async () => {
  const phone = fakePlatform({ workspace: on() });
  jest.spyOn(phone.services.account, 'status').mockResolvedValue(signedInStatus);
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
  expect(phone.register).toHaveBeenCalledWith('ExponentPushToken[a]', [], {
    reminders: true,
    kinds: [],
  });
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

test('asking to hear of waiting things registers, also with reminders off', async () => {
  const phone = await signedIn();
  jest.mocked(phone.notifier.pushToken).mockResolvedValue('ExponentPushToken[a]');
  await phone.services.start();
  await settle();
  await phone.services.setReminders(false);
  await settle();
  await phone.services.setNotify({ notifyWaiting: true });
  await settle();
  expect(phone.register).toHaveBeenLastCalledWith('ExponentPushToken[a]', expect.any(Array), {
    reminders: false,
    kinds: ['waiting'],
  });
});

test('with widgets the phone can be woken without any notifications', async () => {
  const { platform } = fakePlatform({ workspace: used() });
  platform.glance = { ...platform.glance, available: true };
  const services = createServices(platform);
  jest.spyOn(services.account, 'status').mockResolvedValue(signedInStatus);
  const register = jest.spyOn(services.account, 'register').mockResolvedValue();
  jest.mocked(platform.notifier.pushToken).mockResolvedValue('ExponentPushToken[a]');
  await services.start();
  await settle();
  expect(platform.notifier.pushToken).toHaveBeenCalledWith(true);
  expect(register).toHaveBeenLastCalledWith('ExponentPushToken[a]', expect.any(Array), {
    reminders: false,
    kinds: [],
    quiet: true,
  });
});

describe('woken by a push', () => {
  async function asleep() {
    const phone = fakePlatform({ workspace: sample() });
    let visible = false;
    let locked = false;
    phone.platform.visible = () => visible;
    let show: (on: boolean) => void = () => {};
    phone.platform.onVisible = (listener) => (show = listener);
    const { read } = phone.platform.storage;
    phone.platform.storage.read = async (key) => {
      if (locked) throw new Error('User interaction is not allowed.');
      return read(key);
    };
    const services = createServices(phone.platform);
    jest.spyOn(services.account, 'status').mockResolvedValue(signedInStatus);
    jest.spyOn(services.account, 'keep').mockResolvedValue();
    const sync = jest.spyOn(services.account, 'sync').mockImplementation(async (workspace) => {
      const known = workspace.rooms[0]!.messages.some(({ id }) => id === 'm9');
      const answer = {
        id: 'm9',
        role: 'assistant' as const,
        agentId: 'maxelle',
        text: 'Here.',
        createdAt: new Date().toISOString(),
      };
      return {
        ticket: 't',
        apiKeys: {},
        ...(known ? {} : { workspace: addMessage(workspace, 'r1', answer) }),
      } as never;
    });
    return {
      ...phone,
      services,
      sync,
      lock: (on: boolean) => (locked = on),
      open() {
        visible = true;
        show(true);
      },
    };
  }

  test('brings the answer in and does not ring a second time', async () => {
    const { services, platform } = await asleep();
    await services.start();
    await services.setNotify({ notifyAnswers: true });
    await services.wokenUp(false);
    expect(services.store.view.workspace.rooms[0]!.messages.at(-1)!.id).toBe('m9');
    expect(platform.notifier.show).not.toHaveBeenCalled();
  });

  test('while the phone is locked nothing is touched, and opening the app opens the data', async () => {
    const { services, sync, stored, lock, open } = await asleep();
    const before = stored.get('workspace');
    lock(true);
    expect(await services.wokenUp(false)).toBe(false);
    expect(services.store.view.status).toBe('error');
    expect(sync).not.toHaveBeenCalled();
    expect(stored.get('workspace')).toBe(before);
    lock(false);
    open();
    await settle();
    expect(services.store.view.status).toBe('ready');
    expect(services.store.view.workspace.rooms[0]!.id).toBe('r1');
  });

  test('a start asked for twice happens once', async () => {
    const { services, platform } = await asleep();
    const read = jest.spyOn(platform.storage, 'read');
    await Promise.all([services.start(), services.start()]);
    expect(read.mock.calls.filter(([key]) => key === 'workspace')).toHaveLength(1);
  });
});

test('only our own pushes wake the app', () => {
  const push = (data: unknown) => ({ data: { dataString: JSON.stringify(data) } });
  expect(readWake(push({ quiet: true }))).toEqual({ over: false });
  expect(readWake(push({ quiet: true, over: true }))).toEqual({ over: true });
  expect(readWake(push({ id: 'a', sealed: 'x', notice: true }))).toEqual({ over: false });
  for (const other of [undefined, {}, { data: { dataString: '{' } }, push(null), push({ id: 'a' })])
    expect(readWake(other)).toBeUndefined();
});

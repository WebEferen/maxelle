import { act, fireEvent, screen } from 'expo-router/testing-library';
import {
  addMessage,
  createRoom,
  shareMind,
  mindSnapshot,
  mindOf,
  type Device,
} from '@maxelle/core';
import type { Plan } from '../../../packages/sync/plan';
import { open, settle } from './app';
import { fakePlatform, used } from './fake';

jest.mock('expo-camera', () => ({
  CameraView: jest.requireActual('react-native').View,
  useCameraPermissions: () => [null, jest.fn()],
}));

jest.mock('../src/ui/use-may-watch', () => ({ useMayWatch: () => true }));

const mac: Device = { id: 'mac', name: 'MacBook' };

/** The channel as a server would answer it: the join, then who is there. */
function fakeChannel() {
  const sent: { event: string }[] = [];
  let socket: {
    onmessage: ((event: { data: string }) => void) | null;
    onopen: (() => void) | null;
  };
  let topic = '';
  const say = (event: string, payload: object, ref?: string) =>
    socket.onmessage?.({ data: JSON.stringify({ topic, event, payload, ref }) });
  const meta = { metas: [{ phx_ref: 'r1', device: mac.id, kind: 'computer' }] };
  return {
    sent,
    connect(_url: string) {
      socket = { onmessage: null, onopen: null };
      const made = Object.assign(socket, {
        readyState: 1,
        onclose: null,
        close() {},
        send(text: string) {
          const frame = JSON.parse(text) as { topic: string; event: string; ref: string };
          sent.push(frame);
          if (frame.event !== 'phx_join') return;
          topic = frame.topic;
          setTimeout(() => {
            say('phx_reply', { status: 'ok' }, frame.ref);
            say('presence_state', {});
          }, 1);
        },
      });
      setTimeout(() => made.onopen?.(), 1);
      return made as unknown as WebSocket;
    },
    arrive: () => say('presence_diff', { joins: { mac: meta }, leaves: {} }),
    leave: () => say('presence_diff', { joins: {}, leaves: { mac: meta } }),
  };
}

async function start({ path = '/', work = false, plan = 'premium' as Plan } = {}) {
  const said = addMessage(
    createRoom(used(), { id: 'r', title: 'Trip', agentIds: ['maxelle'] }),
    'r',
    { id: 'm', role: 'user', text: 'Plan it.' },
  );
  const now = new Date();
  const workspace = shareMind(said, mindSnapshot(mindOf(said, {}, now), mac, now));
  const channel = fakeChannel();
  const phone = fakePlatform({ workspace });
  phone.platform.socket = (url) => channel.connect(url);
  const { account } = phone.services;
  jest.spyOn(account, 'status').mockResolvedValue({
    state: 'on',
    label: 'ann',
    error: '',
    keys: true,
    plan,
    ...(work ? { work: { on: true } } : {}),
  });
  jest
    .spyOn(account, 'sync')
    .mockResolvedValue({ ticket: 't', plan, apiKeys: {}, ...(work ? { work: { on: true } } : {}) });
  jest.spyOn(account, 'keep').mockResolvedValue();
  jest
    .spyOn(account, 'channelSession')
    .mockResolvedValue({ user: 'u', access: 'a', expires: Date.now() + 3_600_000 });
  jest.spyOn(account, 'usage').mockResolvedValue({ plan, computerSeconds: 27 * 3600 });
  const wake = jest.spyOn(account, 'wake').mockResolvedValue();
  if (path === '/settings') phone.services.syncAvailable = true;
  await open(phone.services, path);
  await settle();
  return { phone, channel, wake };
}
const later = async (ms: number) => {
  await act(async () => void (await jest.advanceTimersByTimeAsync(ms)));
  await settle();
};
const on = 'Your computer is connected. See where Maxelle works';
const off = 'Your computer is not connected. See where Maxelle works';
const button = () => screen.queryByRole('button', { name: /See where Maxelle works/ });

test('nothing is said until it is known, then on, then off', async () => {
  const { channel } = await start();
  expect(button()).toBeNull();
  await act(async () => channel.arrive());
  await settle();
  expect(screen.getByRole('button', { name: on })).toBeTruthy();
  await act(async () => channel.leave());
  await later(10_000);
  // Gone for a moment only.
  expect(screen.getByRole('button', { name: on })).toBeTruthy();
  await later(6000);
  expect(screen.getByRole('button', { name: off })).toBeTruthy();
});

test('a computer that never came is off after a quarter of a minute', async () => {
  await start();
  await later(14_000);
  expect(button()).toBeNull();
  await later(2000);
  expect(screen.getByRole('button', { name: off })).toBeTruthy();
});

test('the sheet names the computer and says what follows', async () => {
  const { channel } = await start();
  await act(async () => channel.arrive());
  await settle();
  await fireEvent.press(screen.getByRole('button', { name: on }));
  await settle();
  expect(screen.getByText('Where Maxelle works')).toBeTruthy();
  expect(screen.getByLabelText('MacBook. On')).toBeTruthy();
  expect(
    screen.getByLabelText(
      'Maxelle in the cloud. Work in the cloud is off. 3 h of 30 h used this month',
    ),
  ).toBeTruthy();
  expect(screen.getByText(/goes there first, and that uses no cloud hours/)).toBeTruthy();
  await act(async () => channel.leave());
  await later(16_000);
  expect(screen.getByLabelText(/^MacBook\. Off or asleep\. Last seen at /)).toBeTruthy();
  expect(
    screen.getByText('Turn on your computer, or turn on work in the cloud in Settings.'),
  ).toBeTruthy();
});

test('with work in the cloud the sheet says that it costs hours', async () => {
  await start({ work: true });
  await later(16_000);
  await fireEvent.press(screen.getByRole('button', { name: off }));
  await settle();
  expect(screen.getByText(/This uses your cloud hours/)).toBeTruthy();
});

test('without a plan the advice names Premium', async () => {
  await start({ plan: 'basic' });
  await later(16_000);
  await fireEvent.press(screen.getByRole('button', { name: off }));
  await settle();
  expect(screen.getByText(/which is part of Premium/)).toBeTruthy();
});

test('a question for a computer that is off says so', async () => {
  const { phone } = await start({ path: '/chat/r' });
  await act(() => phone.services.answer('r', ['maxelle']));
  await settle();
  expect(screen.getByText('Waiting for your computer…')).toBeTruthy();
  await later(16_000);
  expect(
    screen.getByText('Your computer is off or asleep. Your message waits for it.'),
  ).toBeTruthy();
});

test('the cloud computer page says when no hours are needed', async () => {
  const { channel } = await start({ path: '/computer' });
  expect(screen.queryByText(/without using hours/)).toBeNull();
  await act(async () => channel.arrive());
  await settle();
  expect(screen.getByText(/an agent can do this there without using hours/)).toBeTruthy();
});

test('the cloud is woken at once when the computer is off', async () => {
  const { phone, wake } = await start({ work: true });
  await later(16_000);
  await act(() => phone.services.answer('r', ['maxelle']));
  await settle();
  expect(wake).toHaveBeenCalledTimes(1);
});

test('the cloud is left alone while a computer that is on may take it', async () => {
  const { phone, channel, wake } = await start({ work: true });
  await act(async () => channel.arrive());
  await settle();
  await act(() => phone.services.answer('r', ['maxelle']));
  await later(19_000);
  expect(wake).not.toHaveBeenCalled();
  // Nobody took it.
  await later(2000);
  expect(wake).toHaveBeenCalledTimes(1);
});

test('settings keep the long explanations behind Know more', async () => {
  await start({ path: '/settings', work: true });
  const terms = /Your synced data can be read on a computer we host/;
  expect(screen.getByText('Our server can read your synced data while it works.')).toBeTruthy();
  expect(screen.queryByText(terms)).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Know more: Work in the cloud' }));
  await settle();
  expect(screen.getByText(terms)).toBeTruthy();
  expect(screen.getByText(/The code and that computer are deleted/)).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Done' }));
  await settle();
  expect(screen.queryByText(terms)).toBeNull();

  await fireEvent.press(screen.getByRole('button', { name: 'Know more: Approve from this phone' }));
  await settle();
  expect(screen.getByText(/Choose Add a phone on the computer/)).toBeTruthy();
});

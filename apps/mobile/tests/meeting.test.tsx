import { act, fireEvent, screen } from 'expo-router/testing-library';
import { open, settle } from './app';
import { fakePlatform, used } from './fake';

jest.mock('expo-camera', () => ({
  CameraView: jest.requireActual('react-native').View,
  useCameraPermissions: () => [null, jest.fn()],
}));

const phone = () => fakePlatform({ workspace: used() }).services;
const press = async (name: string) => {
  await fireEvent.press(screen.getByRole('button', { name }));
  await settle();
};

test('nothing of meetings is offered until the service says a bot can join', async () => {
  const services = phone();
  await open(services, '/settings');
  await settle();
  expect(screen.queryByRole('button', { name: 'Join a meeting' })).toBeNull();
});

test('the phone sends Maxelle, sees it and takes it out', async () => {
  const services = phone();
  jest
    .spyOn(services.account, 'status')
    .mockResolvedValue({ state: 'on', label: '', error: '', keys: true, plan: 'premium' });
  jest
    .spyOn(services.account, 'sync')
    .mockResolvedValue({ ticket: 't', plan: 'premium', apiKeys: {} });
  jest.spyOn(services.account, 'keep').mockResolvedValue();
  jest.spyOn(services.account, 'meetingBot').mockResolvedValue(true);
  const live = {
    id: 'b1',
    state: 'notes' as const,
    startedAt: '2026-01-10T12:00:00Z',
    minutes: 3,
    most: 100,
  };
  const asked = jest
    .spyOn(services.account, 'meeting')
    .mockImplementation(async (request) =>
      request.do === 'leave' ? [{ ...live, state: 'ended', why: 'left' }] : [live],
    );
  await open(services, '/meeting');
  await act(() => services.cloud.now());
  await settle();
  expect(screen.getByText('Taking notes')).toBeTruthy();
  expect(screen.getByText('3 of 100 min')).toBeTruthy();
  await press('Leave');
  expect(asked).toHaveBeenCalledWith({ do: 'leave', id: 'b1' });
  expect(screen.getByText(/You asked it to leave/)).toBeTruthy();
});

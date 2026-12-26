import { addMessage, createRoom } from '@maxelle/core';
import { fireEvent, screen } from 'expo-router/testing-library';
import { open, settle } from './app';
import { fakePlatform, used } from './fake';

jest.mock('expo-camera', () => ({
  CameraView: jest.requireActual('react-native').View,
  useCameraPermissions: () => [null, async () => ({ granted: true })],
}));

const press = async (name: string | RegExp) => {
  await fireEvent.press(screen.getByRole('button', { name }));
  await settle();
};

function asked() {
  const workspace = addMessage(createRoom(used(), { id: 'r', agentIds: ['maxelle'] }), 'r', {
    role: 'assistant',
    agentId: 'maxelle',
    text: 'Here is what is around you.',
    nearby: { query: 'cafe' },
  });
  const phone = fakePlatform({ workspace });
  const nearby = jest.fn(async (_query: string, latitude: number, longitude: number) =>
    Array.from({ length: 6 }, (_, at) => ({
      name: `Cafe ${at + 1}`,
      address: `Ocean Way ${at + 1}`,
      latitude: latitude + (at + 1) / 1000,
      longitude,
    })),
  );
  Object.assign(phone.places, { nearby });
  return { phone, nearby, path: '/chat/r' };
}

test('a recent reply looks around once permission is on, and names open directions', async () => {
  const { phone, nearby, path } = asked();
  phone.system.location = 'on';
  await open(phone.services, path);
  expect(nearby).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Cafe 5')).toBeTruthy();
  expect(screen.queryByText('Cafe 6')).toBeNull();
  await press('Show more');
  expect(screen.getByText('Cafe 6')).toBeTruthy();
  await press(/^Cafe 1,/);
  await press(/^Google Maps/);
  expect(phone.places.open).toHaveBeenCalledWith(
    expect.stringContaining('https://www.google.com/maps/dir/'),
  );
  await press(/about these$/);
  const { messages } = phone.services.store.view.workspace.rooms.find(({ id }) => id === 'r')!;
  const sent = messages.findLast(({ role }) => role === 'user')!.text;
  expect(sent).toContain('Cafe 6, Ocean Way 6');
  expect(JSON.stringify(phone.services.store.view.workspace)).not.toMatch(/48\.87|123\.39/);
});

test('without permission it waits for a tap', async () => {
  const { phone, nearby, path } = asked();
  await open(phone.services, path);
  expect(nearby).not.toHaveBeenCalled();
  expect(phone.places.ask).not.toHaveBeenCalled();
  await press('Look around me');
  expect(phone.places.ask).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Cafe 1')).toBeTruthy();
});

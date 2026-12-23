import { act, fireEvent, screen } from 'expo-router/testing-library';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';
import { open, settle } from './app';
import { fakePlatform, sample } from './fake';

const press = async (name: string | RegExp) => {
  await fireEvent.press(screen.getByRole('button', { name }));
  await settle();
};
const app = async (path: string) => {
  const phone = fakePlatform({ workspace: sample() });
  await open(phone.services, path);
  return { ...phone, rooms: () => phone.services.store.view.workspace.rooms };
};

test('renames a conversation, but not to nothing', async () => {
  const phone = await app('/chat/r1');
  await press('Conversation options');
  await press('Rename');
  const field = screen.getByLabelText('Name');
  expect(field.props.value).toBe('This week');
  expect(field.props.maxLength).toBe(180);
  await fireEvent.changeText(field, '  ');
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  await fireEvent.changeText(field, 'Errands');
  await press('Save');
  expect(phone.rooms()[0]!.title).toBe('Errands');
});

test('pins and mutes', async () => {
  const phone = await app('/chat/r1');
  await press('Conversation options');
  await press('Pin');
  await press('Conversation options');
  await press('Mute');
  expect(phone.rooms()[0]).toMatchObject({ pinned: true, muted: true });
  await press('Conversation options');
  expect(screen.getByRole('button', { name: 'Unpin' })).toBeTruthy();
});

test('deletes only after a confirmation', async () => {
  const phone = await app('/chat/r1');
  await press('Conversation options');
  await press('Delete');
  expect(phone.rooms()).toHaveLength(1);
  await press('Delete conversation');
  expect(phone.rooms()).toHaveLength(0);
  expect(screen.getByText('No conversations yet')).toBeTruthy();
});

test('offers the same from a row in Chats, also to a screen reader', async () => {
  const phone = await app('/chats');
  const row = screen.getByRole('button', { name: /^This week,/ });
  expect(row.props.accessibilityActions.map((action: { label: string }) => action.label)).toEqual([
    'Rename',
    'Pin',
    'Mute',
    'Add an agent',
    'Delete',
  ]);
  await act(async () =>
    fireEvent(row, 'accessibilityAction', { nativeEvent: { actionName: 'pin' } }),
  );
  await settle();
  expect(phone.rooms()[0]!.pinned).toBe(true);
  await fireEvent(screen.getByRole('button', { name: /^This week, Pinned/ }), 'longPress');
  await settle();
  await press('Add an agent');
  await press(/^Mira,/);
  expect(phone.rooms()[0]!.agentIds).toEqual(['maxelle', 'mira']);
});

test('a pull down closes the menu, a small one does not', async () => {
  const phone = fakePlatform({ workspace: sample() });
  await open(phone.services, '/chat/' + sample().rooms[0]!.id);
  await fireEvent.press(screen.getByRole('button', { name: 'Conversation options' }));
  await settle();
  const pull = async (to: number) => {
    await act(async () =>
      fireGestureHandler(getByGestureTestId('sheet-pull'), [
        { translationY: 0, velocityY: 0 },
        { translationY: to, velocityY: 0 },
        { translationY: to, velocityY: 0 },
      ]),
    );
    await settle();
  };
  const menu = () => screen.queryByRole('button', { name: 'Close', includeHiddenElements: true });
  await pull(30);
  expect(menu()).toBeTruthy();
  await pull(160);
  expect(menu()).toBeNull();
});

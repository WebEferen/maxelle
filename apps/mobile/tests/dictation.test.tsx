import { act, fireEvent, screen } from 'expo-router/testing-library';
import { AccessibilityInfo, AppState, type AppStateStatus } from 'react-native';
import { setSettings } from '@maxelle/core';
import type { SpeechEvent } from '../src/logic/dictation';
import { dictationLimit } from '../src/ui/use-dictation';
import { open, settle } from './app';
import { fakePlatform, used } from './fake';

let changed: ((state: AppStateStatus) => void)[] = [];
beforeEach(() => {
  changed = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((type, listener) => {
    if (type === 'change') changed.push(listener as (state: AppStateStatus) => void);
    return { remove: () => {} } as ReturnType<typeof AppState.addEventListener>;
  });
});
afterEach(() => jest.restoreAllMocks());

const field = () => screen.getByLabelText('Message');
const press = async (name: string) => {
  await fireEvent.press(screen.getByRole('button', { name }));
  await settle();
};
const hear = async (phone: ReturnType<typeof fakePlatform>, event: SpeechEvent) => {
  await act(async () => phone.mic.hear(event));
  await settle();
};

test('writes what is said after what was typed, and sends nothing by itself', async () => {
  const phone = fakePlatform({ workspace: setSettings(used(), { dictation: 'pl-PL' }) });
  await open(phone.services);
  expect(phone.mic.allow).not.toHaveBeenCalled();
  await fireEvent.changeText(field(), 'Kup');
  await press('Dictate');
  expect(phone.mic.allow).toHaveBeenCalledWith('pl-PL');
  expect(phone.mic.start).toHaveBeenCalledWith('pl-PL');
  await hear(phone, { type: 'downloading' });
  expect(screen.getByText(/Your phone downloads it once/)).toBeTruthy();
  await hear(phone, { type: 'listening' });
  expect(screen.getByText('Listening. Speech stays on this phone.')).toBeTruthy();
  expect(screen.getByTestId('level')).toBeTruthy();
  await hear(phone, { type: 'words', text: 'chleb', final: false });
  expect(field().props.value).toBe('Kup chleb');

  await press('Stop dictation');
  expect(phone.mic.stop).toHaveBeenCalled();
  await hear(phone, { type: 'words', text: 'chleb i mleko.', final: true });
  await hear(phone, { type: 'end' });
  expect(field().props.value).toBe('Kup chleb i mleko.');
  expect(screen.getByRole('button', { name: 'Dictate' })).toBeTruthy();
  expect(phone.services.store.view.workspace.rooms).toEqual([]);
});

test('stops listening on send, on typing and in the background', async () => {
  const phone = fakePlatform({ workspace: used() });
  await open(phone.services);

  await press('Dictate');
  await hear(phone, { type: 'words', text: 'Hello', final: false });
  await fireEvent.changeText(field(), 'Hello!');
  expect(phone.mic.cancel).toHaveBeenCalledTimes(1);
  await hear(phone, { type: 'words', text: 'late words', final: true });
  expect(field().props.value).toBe('Hello!');

  await press('Dictate');
  await act(async () => changed.forEach((listener) => listener('background')));
  expect(phone.mic.cancel).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('button', { name: 'Dictate' })).toBeTruthy();

  await press('Dictate');
  await press('Send');
  expect(phone.mic.cancel).toHaveBeenCalledTimes(3);
  expect(phone.services.store.view.workspace.rooms[0]?.messages[0]?.text).toBe('Hello!');
});

test('stops when the person leaves the screen', async () => {
  const phone = fakePlatform({ workspace: used() });
  await open(phone.services);
  await press('Dictate');
  await press('Settings');
  expect(phone.mic.cancel).toHaveBeenCalledTimes(1);
});

test('stops after the limit, and says why it cannot listen', async () => {
  const phone = fakePlatform({ workspace: used() });
  await open(phone.services, '/chat/new');
  await press('Dictate');
  await act(async () => void (await jest.advanceTimersByTimeAsync(dictationLimit)));
  expect(phone.mic.stop).toHaveBeenCalledTimes(1);
  await hear(phone, { type: 'end', problem: 'Dictation stopped. Try again.' });
  expect(screen.getByText('Dictation stopped. Try again.')).toBeTruthy();

  phone.mic.allow.mockResolvedValueOnce('Allow the microphone for Maxelle.');
  await press('Dictate');
  expect(screen.getByText('Allow the microphone for Maxelle.')).toBeTruthy();
  expect(phone.mic.start).toHaveBeenCalledTimes(1);
});

test('keeps still when the phone asks for less motion', async () => {
  jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);
  await open(fakePlatform({ workspace: used() }).services);
  await press('Dictate');
  expect(screen.getByRole('button', { name: 'Stop dictation' })).toBeTruthy();
  expect(screen.queryByTestId('level')).toBeNull();
});

test('has no button where the phone cannot do it', async () => {
  const phone = fakePlatform({ workspace: used() });
  phone.platform.speech.available = false;
  await open(phone.services);
  expect(screen.queryByRole('button', { name: 'Dictate' })).toBeNull();
});

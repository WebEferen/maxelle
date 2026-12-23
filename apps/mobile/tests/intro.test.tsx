import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { assistantOf, createWorkspace, setProfile } from '@maxelle/core';
import { act, fireEvent, screen } from 'expo-router/testing-library';
import { router } from 'expo-router';
import { Dimensions, Keyboard, StyleSheet } from 'react-native';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';
import { readDots } from '../../desktop/ui/home-art';
import { createServices, type Services } from '../src/services/services';
import { dots } from '../src/ui/maxelle-dots';
import { tabWidths } from '../src/ui/tab-layout';
import { open, settle } from './app';
import { fakePlatform, sample, used } from './fake';

jest.mock('expo-camera', () => ({
  CameraView: jest.requireActual('react-native').View,
  useCameraPermissions: () => [null, async () => ({ granted: true })],
}));

const press = async (name: string | RegExp) => {
  await fireEvent.press(screen.getByRole('button', { name }));
  await settle();
};
const title = (name: string) => screen.getByRole('header', { name });

/** A phone on which signing in is possible. */
function withSync() {
  const phone = fakePlatform();
  return { ...phone, services: createServices({ ...phone.platform, clientId: 'phone' }) };
}

/** Stands in for the account service: signing in ends in the given state. */
function fakeCloud(services: Services, signedIn: () => Promise<unknown>) {
  let view = { state: 'off', label: '', error: '', syncing: false, last: '' };
  const listeners = new Set<() => void>();
  jest.spyOn(services.cloud, 'snapshot').mockImplementation(() => view as never);
  jest.spyOn(services.cloud, 'subscribe').mockImplementation((listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  });
  jest.spyOn(services.cloud, 'act').mockImplementation(async () => {
    await signedIn();
    view = { ...view, state: 'on', last: new Date().toISOString() };
    for (const listener of listeners) listener();
  });
}

describe('a new phone', () => {
  test('is asked one thing at a time, and everything can be left for later', async () => {
    const phone = fakePlatform();
    await open(phone.services);
    expect(title('Meet Maxelle')).toBeTruthy();
    await press('Get started');
    expect(screen.getByText('Step 1 of 5')).toBeTruthy();
    await press('Use only this phone');
    expect(title('What is your name?')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Sam');
    await press('Continue');
    await press('Skip');
    expect(screen.getByText(/Without a key the agents cannot reply/)).toBeTruthy();
    expect(screen.getByText(/this phone sends your message/)).toBeTruthy();
    await press('Skip for now');
    expect(screen.getByText('Step 5 of 5')).toBeTruthy();
    await press('Not now');
    expect(title('You are ready, Sam')).toBeTruthy();
    await press('Go to Home');
    expect(screen.getByRole('button', { name: /First steps/ })).toBeTruthy();
    const { workspace } = phone.services.store.view;
    expect(workspace.profile).toEqual({ name: 'Sam', about: '' });
    expect(workspace.settings.notifications).toBe(false);
    expect(assistantOf(workspace).onboardedAt).not.toBe('');

    await open(phone.services);
    expect(screen.queryByText('Meet Maxelle')).toBeNull();
  });

  test('goes back a step and keeps what was typed', async () => {
    await open(fakePlatform().services);
    await press('Get started');
    await press('Use only this phone');
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Sam');
    await press('Continue');
    await press('Back');
    expect(screen.getByLabelText('Name').props.value).toBe('Sam');
  });

  test('passes over the model question once a key is there', async () => {
    const phone = fakePlatform();
    await open(phone.services);
    await press('Get started');
    await press('Use only this phone');
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Sam');
    await press('Continue');
    await press('Skip');
    expect(title('Add your model key')).toBeTruthy();
    await act(() => phone.services.saveKey('openai', 'sk-test-12345678'));
    await settle();
    expect(title('Get reminders')).toBeTruthy();
    expect(screen.getByText('Step 4 of 4')).toBeTruthy();
  });

  test('says a cancelled sign-in, and lets the person go on without it', async () => {
    const phone = withSync();
    await open(phone.services);
    await press('Get started');
    await press('Sign in');
    expect(screen.getByText(/Signing in was cancelled/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try signing in again' })).toBeEnabled();
    await press('Use only this phone');
    expect(title('What is your name?')).toBeTruthy();
  });

  test('asks only for what the account did not bring', async () => {
    const phone = withSync();
    fakeCloud(phone.services, () =>
      phone.services.store.update((workspace) =>
        setProfile(workspace, { name: 'Sam', about: 'Beta' }),
      ),
    );
    await open(phone.services);
    await press('Get started');
    await press('Sign in');
    expect(title('Add your model key')).toBeTruthy();
    expect(screen.getByText('Step 2 of 3')).toBeTruthy();
  });
});

describe('someone who already uses the app', () => {
  test.each([
    ['conversations', sample()],
    ['a name', setProfile(createWorkspace(), { name: 'Sam' })],
  ])('with %s is not taken through the introduction', async (_, workspace) => {
    await open(fakePlatform({ workspace }).services);
    expect(screen.queryByText('Meet Maxelle')).toBeNull();
    expect(screen.getByRole('tab', { name: 'Home' })).toBeTruthy();
  });

  test('can see the introduction again, and close it', async () => {
    await open(fakePlatform({ workspace: sample() }).services, '/settings');
    await press('Show the introduction again');
    expect(title('Meet Maxelle')).toBeTruthy();
    await press('Close');
    expect(screen.queryByText('Meet Maxelle')).toBeNull();
  });
});

describe('first steps on Home', () => {
  const row = (title: string, done: number) =>
    screen.getByRole('button', { name: `${title}. First steps, ${done} of 3 done` });

  test('show the next one in a row, and the whole list from it', async () => {
    const phone = fakePlatform({ workspace: sample() });
    await open(phone.services);
    await fireEvent.press(row('Add a model key', 2));
    await settle();
    for (const label of ['Write your first message, done', 'Add something to your plan, done'])
      expect(screen.getByLabelText(label)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /, done$/ })).toBeNull();
    await press('Hide first steps');
    expect(screen.queryByRole('button', { name: /First steps/ })).toBeNull();
    await open(createServices(phone.platform));
    expect(screen.queryByRole('button', { name: /First steps/ })).toBeNull();
  });

  test('say "All set" once everything is done, then leave for good', async () => {
    const phone = fakePlatform({ workspace: sample() });
    await open(phone.services);
    await act(() => phone.services.saveKey('openai', 'sk-test-12345678'));
    await settle();
    expect(screen.getByText('All set')).toBeTruthy();
    await act(async () => void (await jest.advanceTimersByTimeAsync(3000)));
    expect(screen.queryByText('All set')).toBeNull();
    await act(() => phone.services.removeKey('openai'));
    expect(screen.queryByRole('button', { name: /First steps/ })).toBeNull();
  });

  test('give way to the keyboard', async () => {
    const shown: (() => void)[] = [];
    jest.spyOn(Keyboard, 'addListener').mockImplementation((event, listener) => {
      if (event === 'keyboardWillShow') shown.push(listener as () => void);
      return { remove: () => {} } as never;
    });
    await open(fakePlatform({ workspace: sample() }).services);
    await act(async () => shown.forEach((listener) => listener()));
    expect(screen.queryByRole('button', { name: /First steps|^Next up/ })).toBeNull();
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.getByLabelText('Message')).toBeTruthy();
    jest.mocked(Keyboard.addListener).mockRestore();
  });

  test('keep the day in one row however full it is', async () => {
    await open(fakePlatform({ workspace: sample() }).services);
    expect(screen.getByRole('button', { name: /^Next up: .*more\. Open the plan$/ })).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: /^Next up:/ }));
    await settle();
    expect(screen.getByRole('tab', { name: 'Plan', selected: true })).toBeTruthy();
  });

  test('keeps the other phone setting when one is saved', async () => {
    const phone = fakePlatform({ workspace: used() });
    await phone.services.start();
    await phone.services.dismissSteps();
    await phone.services.setHideTitles(true);
    expect(JSON.parse(phone.stored.get('prefs')!)).toEqual({
      hideTitles: true,
      stepsDismissed: true,
    });
  });
});

describe('the tab bar', () => {
  const names = ['Home', 'Activity', 'Chats', 'Plan', 'Team'];
  const inner = Dimensions.get('window').width - 38;
  const styleOf = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style);
  const settled = (active: number) => {
    const widths = names.map((_, index) => Number(styleOf('tab-slot-' + index).width));
    for (const width of widths) expect(width).toBeGreaterThanOrEqual(44);
    expect(widths.reduce((sum, width) => sum + width)).toBeCloseTo(inner);
    expect(widths[active]).toBe(108);
    names.forEach((_, index) => {
      const name = styleOf('tab-name-' + index);
      expect(name.opacity).toBe(index === active ? 1 : 0);
      if (index === active) expect(Number(name.maxWidth)).toBeGreaterThanOrEqual(60);
    });
  };

  test.each([[[1, 2, 3, 4, 0]], [[4, 0, 4, 0]], [[3, 1, 4, 2, 0, 2]], [[0, 0, 1, 1, 0]]])(
    'stays whole through quick taps %j',
    async (order) => {
      await open(fakePlatform({ workspace: sample() }).services);
      for (const index of order)
        await fireEvent.press(screen.getByRole('tab', { name: names[index] }));
      await settle();
      settled(order.at(-1)!);
    },
  );

  test('stays whole after other screens were open', async () => {
    await open(fakePlatform({ workspace: sample() }).services);
    await press('Settings');
    await press('Back');
    settled(0);
    await fireEvent.press(screen.getByRole('tab', { name: 'Chats' }));
    await settle();
    await act(async () => router.push('/chat/r1'));
    await settle();
    await press('Back to chats');
    settled(2);
  });

  test('shows no name and changes no width for focus or a press', async () => {
    await open(fakePlatform({ workspace: sample() }).services);
    for (const event of ['focus', 'pressIn']) {
      await fireEvent(screen.getByRole('tab', { name: 'Plan' }), event);
      await settle();
      settled(0);
    }
    expect(StyleSheet.flatten(screen.getByRole('tab', { name: 'Plan' }).props.style)).toMatchObject(
      {
        borderWidth: 2,
      },
    );
  });

  test('fits every tab on narrow phones, with one or two names open', () => {
    for (const width of [282, 337, 352, 392])
      for (const opened of [[0], [4], [0, 1], [2, 4]]) {
        const widths = tabWidths(width, 5, opened);
        for (const one of widths) expect(one).toBeGreaterThanOrEqual(44);
        expect(widths.reduce((sum, one) => sum + one)).toBeCloseTo(width);
      }
  });

  test('opens the tab the finger is lifted over', async () => {
    await open(fakePlatform({ workspace: sample() }).services);
    await act(async () =>
      fireGestureHandler(getByGestureTestId('tab-slide'), [
        { x: 30, y: 20 },
        { x: 300, y: 20 },
        { x: 480, y: 20 },
      ]),
    );
    await settle();
    expect(screen.getByRole('tab', { name: 'Plan', selected: true })).toBeTruthy();
  });
});

test("the phone's dots are the desktop's", () => {
  const svg = readFileSync(join(__dirname, '../../desktop/ui/assets/maxelle.svg'), 'utf8');
  const expected = readDots(svg).flatMap((dot) => [
    dot.x,
    dot.y,
    dot.size,
    Math.round(dot.shade * 255),
  ]);
  expect(dots.split(' ').map(Number)).toEqual(expected);
});

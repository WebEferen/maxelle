import { act, fireEvent, screen } from 'expo-router/testing-library';
import { AccessibilityInfo } from 'react-native';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';
import { createCode } from '../../../packages/sync/seal';
import { pairText } from '../../../packages/sync/pair';
import { dayName } from '../src/logic/views';
import { createServices } from '../src/services/services';
import { controls, heightOf, nameOf, open, settle } from './app';
import { day, fakePlatform, sample, used } from './fake';

const mockAllowed = jest.fn(async () => ({ granted: true }));
jest.mock('expo-camera', () => ({
  CameraView: jest.requireActual('react-native').View,
  useCameraPermissions: () => [null, mockAllowed],
}));

const press = async (name: string | RegExp) => {
  await fireEvent.press(screen.getByRole('button', { name }));
  await settle();
};

describe('an empty phone', () => {
  test('says what is empty and what is missing', async () => {
    await open(fakePlatform({ workspace: used() }).services);
    expect(screen.getByRole('button', { name: /^Write your first message/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Not syncing/ })).toBeTruthy();
  });

  test.each([
    ['/chats', 'No conversations yet'],
    ['/plan', 'Nothing planned'],
    ['/activity', 'All quiet'],
  ])('%s is empty', async (path, title) => {
    await open(fakePlatform({ workspace: used() }).services, path);
    expect(screen.getByText(title)).toBeTruthy();
  });

  test('keeps the message when there is no key, and calls nobody', async () => {
    const phone = fakePlatform({ workspace: used() });
    await open(phone.services);
    await fireEvent.changeText(screen.getByLabelText('Message'), 'Hello');
    await press('Send');
    expect(
      screen.getByText(/Turn on syncing in Settings, so your computer can answer/),
    ).toBeTruthy();
    expect(phone.services.store.view.workspace.rooms[0]?.messages[0]?.text).toBe('Hello');
    expect(phone.fetch).not.toHaveBeenCalled();
  });

  test('shows that syncing is not available yet', async () => {
    await open(fakePlatform({ workspace: used() }).services, '/settings');
    expect(screen.getByText('Syncing is not available on the phone yet')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled();
  });

  test('says so when the stored data cannot be read, and leaves it alone', async () => {
    const phone = fakePlatform();
    phone.stored.set('workspace', '{broken');
    await open(phone.services);
    expect(screen.getByText('Maxelle could not open')).toBeTruthy();
    expect(phone.stored.get('workspace')).toBe('{broken');
  });
});

describe('a phone in use', () => {
  test('streams a reply with the plan, and offers no key anywhere', async () => {
    const phone = fakePlatform({ plan: true, reply: 'It is on your list.' });
    await open(phone.services, '/settings');
    expect(screen.getByText('Plan quota')).toBeTruthy();
    expect(screen.queryByText(/API key|Gemini/)).toBeNull();

    await open(phone.services, '/chat/new');
    await fireEvent.changeText(screen.getByLabelText('Message'), 'Buy bread');
    await press('Send');
    expect(screen.getByText('It is on your list.')).toBeTruthy();
  });

  test('ticks a task off', async () => {
    const phone = fakePlatform({ workspace: sample() });
    await open(phone.services, '/plan');
    await fireEvent.press(screen.getByRole('checkbox', { name: 'Water the plants' }));
    await settle();
    expect(phone.services.store.view.workspace.tasks[0]?.done).toBe(true);
    expect(screen.getByRole('checkbox', { name: 'Water the plants' })).toBeChecked();
  });

  test('a finger pulls the calendar a week on or back, and a short pull leaves it', async () => {
    await open(fakePlatform({ workspace: sample() }).services, '/plan');
    const name = (offset: number) =>
      dayName(day(offset), { weekday: 'long', month: 'long', day: 'numeric' });
    const pull = async (x: number) => {
      await act(async () =>
        fireGestureHandler(getByGestureTestId('week-slide'), [
          { translationX: 0, velocityX: 0 },
          { translationX: x / 2, velocityX: 0 },
          { translationX: x, velocityX: 0 },
        ]),
      );
      await settle();
    };
    const chosen = (offset: number) =>
      screen.getByRole('tab', { name: name(offset), selected: true });
    expect(chosen(0)).toBeTruthy();
    await pull(-40);
    expect(chosen(0)).toBeTruthy();
    await pull(-300);
    expect(chosen(7)).toBeTruthy();
    await pull(300);
    await pull(300);
    expect(chosen(-7)).toBeTruthy();
    await press('Next week');
    expect(chosen(0)).toBeTruthy();
  });

  test('adds an event with a reminder', async () => {
    const phone = fakePlatform({ workspace: sample() });
    await open(phone.services, `/add?date=${day(2)}`);
    await press('Event');
    await fireEvent.changeText(screen.getByLabelText('Title'), 'Dentist');
    await press(/^Starts, /);
    await press('Hour 09');
    await press('Minutes 00');
    await fireEvent(screen.getByRole('switch', { name: 'Remind me' }), 'valueChange', true);
    await press('Save');
    const event = phone.services.store.view.workspace.events.find((e) => e.title === 'Dentist');
    expect(event).toMatchObject({ date: day(2), start: '09:00', end: '09:30' });
    expect(phone.alarms.at(-1)?.map((alarm) => alarm.title)).toContain('Dentist');
  });

  test('moves one of two overlapping events', async () => {
    const phone = fakePlatform({ workspace: sample() });
    await open(phone.services, '/clash');
    await press('Move it');
    const [vet, call] = phone.services.store.view.workspace.events;
    expect(vet?.start).toBe('17:00');
    expect(`${call?.date} ${call?.start}`).not.toBe(`${day(1)} 17:00`);
  });

  test('hides reminder titles when asked', async () => {
    const workspace = sample();
    workspace.settings.notifications = true;
    workspace.tasks[0]!.reminderAt = new Date(Date.now() + 3_600_000).toISOString();
    const phone = fakePlatform({ workspace });
    await open(phone.services, '/settings');
    await fireEvent(
      screen.getByRole('switch', { name: 'Hide titles in reminders' }),
      'valueChange',
      true,
    );
    await settle();
    expect(phone.alarms.at(-1)?.map((alarm) => alarm.title)).toEqual(['Reminder']);
  });
});

test('settings count the days that were used', async () => {
  await open(fakePlatform({ workspace: sample() }).services, '/settings');
  expect(screen.getByText('Your days with Maxelle')).toBeTruthy();
  expect(screen.getByText(/in the last 16 weeks/)).toBeTruthy();
});

describe('accessibility', () => {
  test.each([
    '/',
    '/activity',
    '/chats',
    '/chat/r1',
    '/plan',
    '/team',
    '/settings',
    '/clash',
    '/mind',
    '/add',
    '/welcome',
    '/welcome?start=account',
  ])('%s: everything to press has a name and is tall enough', async (path) => {
    await open(fakePlatform({ workspace: sample() }).services, path);
    const all = controls();
    expect(all.length).toBeGreaterThan(0);
    for (const control of all) {
      expect(nameOf(control)).not.toBe('');
      // The system sizes its own switch.
      if (control.props.accessibilityRole !== 'switch' && control.type !== 'RCTSwitch')
        expect(heightOf(control)).toBeGreaterThanOrEqual(44);
    }
  });

  test('text fields are named', async () => {
    await open(fakePlatform({ workspace: used() }).services, '/add');
    for (const label of ['Title', /^Date, /, 'Time, No time'])
      expect(screen.getByLabelText(label)).toBeTruthy();
  });

  test('a day and a time are picked, and can be taken away from a task', async () => {
    const phone = fakePlatform({ workspace: used() });
    await open(phone.services, '/add?date=2026-12-30');
    await fireEvent.changeText(screen.getByLabelText('Title'), 'Plants');
    await press('Date, Wednesday, December 30');
    await press('Next month');
    expect(screen.getByText('January 2027')).toBeTruthy();
    await press('Tuesday, January 5');
    await press('Time, No time');
    await press('Hour 07');
    await press('Minutes 35');
    await press('Save');
    const saved = () => phone.services.store.view.workspace.tasks.find((t) => t.title === 'Plants');
    expect(saved()).toMatchObject({ date: '2027-01-05', time: '07:35' });
    await open(phone.services, `/add?kind=task&id=${saved()!.id}`);
    await press('Time, 07:35');
    await press('No time');
    await press('Date, Tuesday, January 5');
    await press('No date');
    await press('Save');
    expect(saved()).toMatchObject({ date: '', time: '' });
  });

  test('screens do not slide when motion is reduced', async () => {
    const reduced = jest
      .mocked(AccessibilityInfo.isReduceMotionEnabled)
      .mockResolvedValueOnce(true);
    await open(fakePlatform({ workspace: used() }).services);
    expect(reduced).toHaveBeenCalled();
  });
});

describe('signed in on a second device', () => {
  const signedIn = () => {
    const { platform, secrets, fetch } = fakePlatform();
    const session = { user: 'u', label: '', access: 'a', refresh: 'r', expires: Date.now() + 9e6 };
    secrets.set('account.session', JSON.stringify(session));
    return { services: createServices({ ...platform, syncAvailable: true }), fetch };
  };

  test('scans the sync code once and ignores other QR codes', async () => {
    const { services } = signedIn();
    const enter = jest.spyOn(services.cloud, 'enter').mockResolvedValue();
    await open(services, '/settings');
    await press('Connect your computer');
    await press('Scan to connect');
    const camera = screen.getByTestId('camera');
    const see = (data: string) => fireEvent(camera, 'barcodeScanned', { data });
    await see('https://example.com');
    expect(enter).not.toHaveBeenCalled();
    const code = await createCode();
    await see(pairText(code));
    await settle();
    expect(enter).toHaveBeenCalledTimes(1);
    expect(enter).toHaveBeenCalledWith(code);
    expect(screen.queryByTestId('camera')).toBeNull();
  });

  test('says how to go on without the camera', async () => {
    mockAllowed.mockResolvedValueOnce({ granted: false });
    await open(signedIn().services, '/welcome?start=account');
    await press('Scan to connect');
    expect(screen.queryByTestId('camera')).toBeNull();
    expect(screen.getByText(/may not use the camera/)).toBeTruthy();
    expect(screen.getByLabelText('Sync code')).toBeTruthy();
  });

  test('shows this month of the account, with nothing to buy', async () => {
    const { services } = signedIn();
    jest.spyOn(services.account, 'status').mockResolvedValue({
      state: 'on',
      label: '',
      error: '',
      keys: false,
      plan: 'premium',
    });
    jest.spyOn(services.account, 'usage').mockResolvedValue({
      plan: 'premium',
      computerSeconds: 12 * 3600,
      billing: {
        open: true,
        subscribed: true,
        renewsAt: '2027-01-12T12:00:00Z',
        credits: 4_200_000,
      },
    });
    jest.spyOn(services.account, 'sync').mockResolvedValue({ ticket: 't', plan: 'premium' });
    jest.spyOn(services.account, 'keep').mockResolvedValue();
    await open(services, '/settings');
    await act(() => services.cloud.now());
    await settle();
    expect(screen.getByLabelText(/Cloud computer: 12 h left/)).toBeTruthy();
    expect(screen.getByLabelText(/Extra credits: 4,200 left/)).toBeTruthy();
    expect(screen.getByText('Your plan renews on January 12.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /buy|add credits/i })).toBeNull();
  });
});

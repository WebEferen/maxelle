import { addTask, recordPlace, removePlace, setPlaceOf, setSettings } from '@maxelle/core';
import { act, fireEvent, screen } from 'expo-router/testing-library';
import { AppState, Linking } from 'react-native';
import { controls, heightOf, nameOf, open, settle } from './app';
import { fakePlatform, sample, used } from './fake';

jest.mock('expo-camera', () => ({
  CameraView: jest.requireActual('react-native').View,
  useCameraPermissions: () => [null, async () => ({ granted: true })],
}));

const press = async (name: string | RegExp) => {
  await fireEvent.press(screen.getByRole('button', { name }));
  await settle();
};
const toggle = async (name: string, value = true) => {
  await fireEvent(screen.getByRole('switch', { name }), 'valueChange', value);
  await settle();
};
const nemo = { latitude: -48.876667, longitude: -123.393333, radius: 200 };

/** A task at the shop, with the point already known to this phone. */
function atShop(remind: boolean) {
  const workspace = setPlaceOf(
    setSettings(addTask(used(), { id: 't1', title: 'Buy batteries' }), { notifications: true }),
    'task',
    't1',
    { name: 'Shop', ...(remind ? { remind: 'arrive' as const } : {}) },
  );
  const phone = fakePlatform({ workspace });
  phone.system.vault = JSON.stringify({
    points: { [workspace.places![0]!.id]: nemo },
    planned: {},
    fired: {},
  });
  return phone;
}

async function newPlace(name: string) {
  await press('Where, add a place');
  await fireEvent.changeText(screen.getByLabelText('Name of the place'), name);
}

describe('a place on a task', () => {
  test('is typed, checked before use and saved without asking for location', async () => {
    const phone = fakePlatform({ workspace: used() });
    await open(phone.services, '/add');
    await fireEvent.changeText(screen.getByLabelText('Title'), 'Buy batteries');
    await newPlace('Shop');
    await fireEvent.changeText(screen.getByLabelText('Address'), 'Ocean Way 1');
    await press('Find this address');
    expect(screen.getByText('Found: 1 Ocean Way, Point Nemo')).toBeTruthy();
    await press('Use this point');
    await press('Done');
    await press('Save');
    const { workspace } = phone.services.store.view;
    const saved = recordPlace(workspace, 'task', workspace.tasks[0]!.id)!;
    expect(saved.place).toMatchObject({ name: 'Shop', located: true });
    expect(phone.services.places.snapshot().points[saved.place.id]).toEqual(nemo);
    expect(JSON.stringify(workspace)).not.toMatch(/48\.87|Ocean/);
    expect(phone.places.ask).not.toHaveBeenCalled();
  });

  test('asks for location only after Continue, then reminds on arrival', async () => {
    const phone = atShop(false);
    await open(phone.services, '/add?kind=task&id=t1');
    expect(phone.places.ask).not.toHaveBeenCalled();
    await toggle('Remind me there');
    expect(screen.getByText('Remind you at the right place')).toBeTruthy();
    expect(screen.getByText(/keeps no record of where you go/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /pick a time|not now|cancel/i })).toBeNull();
    expect(phone.places.ask).not.toHaveBeenCalled();
    await press('Continue');
    expect(phone.places.ask).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('radio', { name: 'When I arrive' })).toBeChecked();
    await press('Save');
    expect([...phone.system.watched.keys()]).toEqual(['place:task:t1']);
  });

  test('offers a time after a refusal, and blocks nothing else', async () => {
    const phone = atShop(false);
    phone.places.ask.mockImplementation(async () => {
      phone.system.location = 'off';
      return false;
    });
    const settings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
    await open(phone.services, '/add?kind=task&id=t1');
    await toggle('Remind me there');
    await press('Continue');
    expect(screen.getByText(/Location is off for Maxelle/)).toBeTruthy();
    await press('Open settings');
    expect(settings).toHaveBeenCalled();
    await press('Take me there, Shop');
    await press(/^Google Maps/);
    expect(phone.places.open).toHaveBeenCalledWith(
      expect.stringContaining('https://www.google.com/maps/dir/'),
    );
    await press('Pick a time instead');
    expect(screen.getByRole('switch', { name: 'Remind me' }).props.value).toBe(true);
    await press('Save');
    expect(phone.system.watched.size).toBe(0);
  });

  test('asks again once "Allow Once" has run out', async () => {
    const phone = atShop(true);
    await open(phone.services, '/add?kind=task&id=t1');
    expect(screen.getByText(/has to ask again/)).toBeTruthy();
    await press('Ask again');
    await press('Continue');
    expect(screen.queryByText(/has to ask again/)).toBeNull();
  });

  test('saves where the person is, or says the location is too rough', async () => {
    const phone = fakePlatform({ workspace: used() });
    await open(phone.services, '/add');
    await newPlace('Office');
    phone.system.accuracy = 3000;
    await press('Use where I am now');
    expect(screen.getByText('Save where you are')).toBeTruthy();
    await press('Continue');
    expect(screen.getByText(/only a rough location/)).toBeTruthy();
    phone.system.accuracy = 12;
    await press('Use where I am now');
    expect(screen.getByText('Point: Where you are now')).toBeTruthy();
  });

  test('has no reminder on Android, and says so', async () => {
    const phone = atShop(false);
    phone.places.system = 'android';
    phone.places.reminds = false;
    await open(phone.services, '/add?kind=task&id=t1');
    expect(screen.queryByRole('switch', { name: 'Remind me there' })).toBeNull();
    expect(screen.getByText(/Android cannot remind you/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Take me there, Shop' })).toBeTruthy();
  });

  test('shows on the plan with a way there', async () => {
    const phone = atShop(false);
    await open(phone.services, '/plan');
    expect(screen.getByText('Shop')).toBeTruthy();
    await press('Take me there, Shop');
    await press(/^Apple Maps/);
    await press('Take me there, Shop');
    expect(phone.places.open).toHaveBeenCalledTimes(2);
  });
});

describe('what this phone notices', () => {
  test('lists the places with their use, renames and deletes one', async () => {
    const phone = atShop(true);
    phone.system.location = 'on';
    await open(phone.services, '/places');
    expect(phone.system.watched.size).toBe(1);
    await press('Shop, 1 task, 1 reminder');
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Corner shop');
    await press('Rename');
    await press('Delete place');
    await press('Delete place');
    expect(phone.services.store.view.workspace.places).toEqual([]);
    expect(phone.services.store.view.workspace.tasks).toHaveLength(1);
    expect(phone.system.watched.size).toBe(0);
    expect(phone.system.vault).not.toMatch(/48\.87/);
  });

  test('deletes all of it', async () => {
    const phone = atShop(true);
    await open(phone.services, '/settings');
    await press('Your places');
    await press('Delete all of it');
    await press('Yes, delete all');
    expect(phone.places.vault.erase).toHaveBeenCalled();
    expect(screen.getByText('No places yet')).toBeTruthy();
  });

  test('frees the reminder of a place deleted on the computer', async () => {
    const phone = atShop(true);
    phone.system.location = 'on';
    await open(phone.services);
    expect(phone.system.watched.size).toBe(1);
    const { store } = phone.services;
    await act(() => store.update((now) => removePlace(now, now.places![0]!.id)));
    await settle();
    expect(phone.system.watched.size).toBe(0);
  });
});

describe('what Maxelle may use', () => {
  const rows = ['Notifications', 'Location', 'Microphone'];
  const list = async (path: '/settings' | 'intro') => {
    const phone = fakePlatform(path === 'intro' ? {} : { workspace: sample() });
    await open(phone.services, path === 'intro' ? '/' : path);
    if (path === 'intro') {
      await press('Get started');
      await press('Use only this phone');
      await fireEvent.changeText(screen.getByLabelText('Name'), 'Sam');
      await press('Continue');
      await press('Skip');
      await press('Continue');
      await press('Continue');
    }
    return phone;
  };
  const texts = () =>
    rows.map((row) => screen.getByRole('button', { name: `Set up, ${row}` }) && row);

  test.each(['intro', '/settings'] as const)(
    'on %s has the same rows and asks nothing without a touch',
    async (path) => {
      const phone = await list(path);
      expect(texts()).toEqual(rows);
      for (const use of [
        'Reminders, and a note when something waits for your answer.',
        'To save a place when you ask, remind you when you get there and find places near you. Maxelle keeps no record of where you go.',
        'To write down what you dictate. Speech becomes text on this phone.',
      ])
        expect(screen.getByText(use)).toBeTruthy();
      expect(phone.places.ask).not.toHaveBeenCalled();
      expect(phone.mic.allow).not.toHaveBeenCalled();
      expect(phone.services.store.view.workspace.settings.notifications).toBe(false);
      for (const control of controls().filter((node) => /^Set up|^How|^Next/.test(nameOf(node))))
        expect(heightOf(control)).toBeGreaterThanOrEqual(44);
    },
  );

  test('offers the calendars of the phone and asks only after a touch', async () => {
    let state: 'granted' | 'undetermined' = 'undetermined';
    const request = jest.fn(async () => (state = 'granted' as const));
    const phone = fakePlatform({
      workspace: sample(),
      calendar: {
        possible: ['apple', 'google'],
        permission: async () => state,
        request,
        targets: async () => ({}),
        list: async () => [],
        get: async () => undefined,
        create: async () => 'copy',
        update: async () => {},
        remove: async () => {},
        openSettings: async () => {},
      },
    });
    await open(phone.services, '/settings');
    expect(request).not.toHaveBeenCalled();
    await press('Set up, Calendar');
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('Calendar is on')).toBeTruthy();
  });

  test('can be left as it is', async () => {
    const phone = await list('intro');
    await press('Next');
    expect(screen.getByRole('header', { name: 'You are ready, Sam' })).toBeTruthy();
    expect(phone.places.ask).not.toHaveBeenCalled();
  });

  test('says Off after a refusal, and reads the system again on the way back', async () => {
    const listeners: ((state: string) => void)[] = [];
    const spy = jest.spyOn(AppState, 'addEventListener').mockImplementation((_, listener) => {
      listeners.push(listener as (state: string) => void);
      return { remove: () => {} } as never;
    });
    const phone = await list('/settings');
    phone.places.ask.mockImplementation(async () => {
      phone.system.location = 'off';
      return false;
    });
    await press('Set up, Location');
    expect(screen.getByText('Off. You can turn it on in your phone’s settings.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Set up, Location' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open settings for Location' })).toBeTruthy();
    phone.system.location = 'on';
    phone.system.microphone = 'on';
    await act(async () => listeners.forEach((listener) => listener('active')));
    await settle();
    expect(screen.getByLabelText('Location is on')).toBeTruthy();
    expect(screen.getByLabelText('Microphone is on')).toBeTruthy();
    spy.mockImplementation(() => ({ remove: () => {} }) as never);
  });

  test('turns reminders on from its row', async () => {
    const phone = await list('/settings');
    phone.system.notifications = 'on';
    await press('Set up, Notifications');
    expect(phone.services.store.view.workspace.settings.notifications).toBe(true);
    expect(phone.services.phone.snapshot().notifyWaiting).toBe(true);
  });
});

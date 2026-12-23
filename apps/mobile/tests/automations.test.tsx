import { fireEvent, screen } from 'expo-router/testing-library';
import { saveAutomation, saveFlow, type Workspace } from '@maxelle/core';
import { controls, heightOf, nameOf, open, settle } from './app';
import { fakePlatform, used } from './fake';

jest.mock('expo-camera', () => ({
  CameraView: jest.requireActual('react-native').View,
  useCameraPermissions: () => [null, jest.fn()],
}));

const press = async (name: string | RegExp, role: 'button' | 'radio' | 'checkbox' = 'button') => {
  await fireEvent.press(screen.getByRole(role, { name }));
  await settle();
};
const news = (workspace: Workspace) =>
  saveAutomation(workspace, {
    id: 'news',
    title: 'News',
    agentId: 'maxelle',
    instruction: 'Read the news',
    days: [1, 2, 3, 4, 5],
    time: '08:00',
  });

test('an automation is made on the phone and waits for a computer', async () => {
  const phone = fakePlatform({ workspace: used() });
  await open(phone.services, '/automations');
  expect(screen.getByText('Nothing on a schedule')).toBeTruthy();
  expect(screen.getByText('Your computer runs them')).toBeTruthy();
  await fireEvent.press(screen.getAllByRole('button', { name: 'New automation' })[0]!);
  await settle();
  await fireEvent.changeText(screen.getByLabelText('Name'), 'Morning plan');
  await fireEvent.changeText(screen.getByLabelText('What should they do?'), 'Plan my day');
  await fireEvent.changeText(screen.getByLabelText('Time (HH:MM)'), '7:15');
  await press('Saturday', 'checkbox');
  await press('Search', 'radio');
  await press('Save');
  expect(phone.services.store.view.workspace.automations).toMatchObject([
    { title: 'Morning plan', days: [1, 2, 3, 4, 5, 6], time: '07:15', web: true, enabled: true },
  ]);
  expect(screen.getByText(/waiting for your computer/)).toBeTruthy();
});

test('blocks are shown as a list and stay through a change', async () => {
  const workspace = saveFlow(news(used()), 'news', {
    flow: [{ id: 'a', type: 'task', title: 'Water the plants' }],
    days: [],
  });
  const phone = fakePlatform({ workspace });
  await open(phone.services, '/automation?id=news');
  expect(screen.getByText('1. Add the task “Water the plants”')).toBeTruthy();
  expect(screen.queryByLabelText('What should they do?')).toBeNull();
  await fireEvent.changeText(screen.getByLabelText('Name'), 'Garden');
  await press('Save');
  expect(phone.services.store.view.workspace.automations).toMatchObject([
    { title: 'Garden', days: [], flow: [{ type: 'task', title: 'Water the plants' }] },
  ]);
});

test('one is changed, switched off and deleted after a question', async () => {
  const phone = fakePlatform({ workspace: news(used()) });
  const saved = () => phone.services.store.view.workspace.automations;
  await open(phone.services, '/automations');
  await fireEvent(screen.getByRole('switch', { name: 'News' }), 'valueChange', false);
  await settle();
  expect(saved()?.[0]?.enabled).toBe(false);
  await press(/^News, /);
  await fireEvent.changeText(screen.getByLabelText('Time (HH:MM)'), '25:00');
  await press('Save');
  expect(screen.getByText('Pick a time.')).toBeTruthy();
  await press('Delete');
  expect(saved()).toHaveLength(1);
  await press('Delete automation');
  expect(saved()).toHaveLength(0);
});

test('everything on both screens has a name and room for a finger', async () => {
  for (const path of ['/automations', '/automation?id=news']) {
    await open(fakePlatform({ workspace: news(used()) }).services, path);
    for (const control of controls()) {
      expect(nameOf(control)).toBeTruthy();
      // The system sizes its own switch.
      if (control.props.accessibilityRole !== 'switch' && control.type !== 'RCTSwitch')
        expect(heightOf(control)).toBeGreaterThanOrEqual(44);
    }
  }
});

test('the account panel keeps the code and the deletion behind a panel of their own', async () => {
  const phone = fakePlatform({ workspace: used() });
  phone.platform.syncAvailable = true;
  phone.secrets.set(
    'account.session',
    JSON.stringify({
      user: 'u',
      label: 'someone.with.a.long.name@example.com',
      access: 'a',
      refresh: 'r',
      expires: 9e15,
    }),
  );
  phone.secrets.set('account.code', JSON.stringify('AAAAA-BBBBB'));
  const { createServices } = jest.requireActual('../src/services/services');
  await open(createServices(phone.platform), '/settings');
  expect(screen.getByText('someone.with.a.long.name@example.com').props.numberOfLines).toBe(1);
  expect(screen.queryByText('AAAAA-BBBBB')).toBeNull();
  await press('Show sync code');
  expect(screen.getByText('AAAAA-BBBBB')).toBeTruthy();
  await press('Done');
  expect(screen.getByRole('switch', { name: 'Sync API keys' })).toBeTruthy();
  await press('Delete the synced copy');
  await press('Keep it');
  expect(screen.queryByText('Delete the synced copy?')).toBeNull();
  await press('Sign out');
  expect(phone.secrets.has('account.session')).toBe(false);
});

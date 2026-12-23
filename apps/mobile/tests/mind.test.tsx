import { fireEvent, screen } from 'expo-router/testing-library';
import { fireGestureHandler, getByGestureTestId } from 'react-native-gesture-handler/jest-utils';
import { askMind, shareMind, type MindSnapshot, type Workspace } from '@maxelle/core';
import { createServices } from '../src/services/services';
import {
  createSphereView,
  layoutSphere,
  projectPoint,
  faceSphere,
} from '../../desktop/ui/mind-sphere';
import { controls, heightOf, nameOf, open, settle } from './app';
import { fakePlatform, used } from './fake';

const node = (id: string, group: MindSnapshot['nodes'][number]['group'], title: string) => ({
  id,
  group,
  title,
  detail: `Detail of ${title}.`,
  evidence: { source: 'Your conversations', count: 3, since: '2026-11-03T12:00:00.000Z' },
  strength: 0.5,
  use: `Use of ${title}.`,
});
const snapshot: MindSnapshot = {
  version: 1,
  device: { id: 'mac', name: 'MacBook' },
  at: new Date().toISOString(),
  nodes: [
    { ...node('habit:a', 'habits', 'Morning news'), forget: 'Stop suggesting' },
    node('habit:b', 'habits', 'Plan the week'),
    node('habit:c', 'habits', 'Before standup'),
    node('habit:d', 'habits', 'Friday review'),
    { ...node('note:e', 'memory', 'Likes tea'), correct: 'I like tea.', forget: 'Forget' },
  ],
  links: [],
};
const known = (mind = snapshot) => shareMind(used(), mind);
const show = async (workspace: Workspace, path = '/mind') => {
  const phone = fakePlatform({ workspace });
  await open(phone.services, path);
  return { phone, asks: () => phone.services.store.view.workspace.mindAsks ?? [] };
};
const press = async (name: string | RegExp) => {
  await fireEvent.press(screen.getByRole('button', { name }));
  await settle();
};
const hidden = (id: string) => screen.getByTestId(id, { includeHiddenElements: true });
const tall = () => {
  for (const control of controls()) {
    expect(nameOf(control)).not.toBe('');
    expect(heightOf(control)).toBeGreaterThanOrEqual(44);
  }
};

test('without a copy and without sync it offers Settings', async () => {
  await show(used());
  expect(screen.getByText('Learned on your computer')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Open Settings' })).toBeTruthy();
});

test('with sync on it says the copy is still to come', async () => {
  const { platform, secrets } = fakePlatform({ workspace: used() });
  const session = { user: 'u', label: '', access: 'a', refresh: 'r', expires: Date.now() + 9e6 };
  secrets.set('account.session', JSON.stringify(session));
  secrets.set('account.code', JSON.stringify('K7QZ2-M4XNP-0R8TV-3HJWC-9ADFG-5BESY-6KQ'));
  const services = createServices({ ...platform, syncAvailable: true });
  await open(services, '/mind');
  expect(services.cloud.snapshot().state).toBe('on');
  expect(screen.getByText('It comes from your computer after its next sync.')).toBeTruthy();
});

test('a copy without anything says so', async () => {
  await show(known({ ...snapshot, nodes: [] }));
  expect(screen.getByText('Nothing learned yet')).toBeTruthy();
});

test('lists what is known, filters it and opens the details', async () => {
  await show(known());
  expect(screen.getByText(/^From MacBook\. Updated /)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Times' })).toBeNull();
  tall();
  await press('Memory');
  expect(screen.queryByRole('button', { name: /^Morning news/ })).toBeNull();
  await press('Likes tea, strength 3 of 5');
  expect(screen.getByText('Detail of Likes tea.')).toBeTruthy();
  expect(screen.getByText('Your conversations, 3 times')).toBeTruthy();
  expect(screen.getByText('November 3')).toBeTruthy();
  expect(screen.getByText('Use of Likes tea.')).toBeTruthy();
  tall();
});

test('a correction waits for the computer and can be withdrawn', async () => {
  const { asks } = await show(known());
  await press(/^Likes tea/);
  await press('Correct');
  await fireEvent.changeText(screen.getByLabelText('New wording'), '  ');
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
  await fireEvent.changeText(screen.getByLabelText('New wording'), 'I like coffee.');
  tall();
  await press('Save');
  expect(asks()).toMatchObject([
    { device: 'mac', request: { kind: 'correct', node: 'note:e', text: 'I like coffee.' } },
  ]);
  expect(screen.getAllByText('Waiting for MacBook')).toHaveLength(2);
  expect(screen.getByRole('button', { name: /Likes tea.*Waiting for MacBook/ })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Correct' })).toBeNull();
  await press('Withdraw');
  expect(asks()).toEqual([]);
  expect(screen.getByRole('button', { name: 'Correct' })).toBeTruthy();
});

test('forgetting asks once first', async () => {
  const { asks } = await show(known());
  await press(/^Morning news/);
  await press('Stop suggesting');
  expect(asks()).toEqual([]);
  await press('Keep it');
  await press('Stop suggesting');
  await press('Stop suggesting');
  expect(asks()).toMatchObject([{ device: 'mac', request: { kind: 'forget', node: 'habit:a' } }]);
});

test('a wish made on the copy of another computer does not count', async () => {
  await show(askMind(known(), 'other', { kind: 'forget', node: 'habit:a' }));
  expect(screen.queryByRole('button', { name: /Waiting for/ })).toBeNull();
});

test('a tap on a point of the sphere opens it', async () => {
  await show(known({ ...snapshot, nodes: [snapshot.nodes[0]!] }));
  const size = { width: 350, height: 380 };
  await fireEvent(hidden('mind-stage'), 'layout', {
    nativeEvent: { layout: size },
  });
  const calls = new Proxy({} as Record<string, unknown>, {
    get: (_, name) =>
      name === 'drawingBufferWidth' ? size.width : name === 'then' ? undefined : () => 1,
  });
  await fireEvent(hidden('mind-gl'), 'contextCreate', calls);
  const [placed] = layoutSphere(snapshot.nodes.slice(0, 1)).nodes;
  const view = createSphereView();
  faceSphere(view, placed!.way, true);
  view.yaw = 0;
  view.pitch = 0.25;
  const { way, reach } = placed!;
  const at = projectPoint({ x: way.x * reach, y: way.y * reach, z: way.z * reach }, view, {
    width: 350,
    height: Math.round(Math.min(420, Math.max(260, 1334 * 0.45))),
  });
  const point = { x: at.x, y: at.y };
  fireGestureHandler(getByGestureTestId('sphere-tap'), [point, point, point]);
  await settle();
  expect(screen.getByText('Detail of Morning news.')).toBeTruthy();
});

test('a phone without GL shows the list alone', async () => {
  await show(known());
  await fireEvent(hidden('mind-stage'), 'layout', {
    nativeEvent: { layout: { width: 350, height: 380 } },
  });
  await fireEvent(hidden('mind-gl'), 'contextCreate', { createProgram: () => null });
  expect(screen.queryByTestId('mind-sphere', { includeHiddenElements: true })).toBeNull();
  expect(screen.getByRole('button', { name: /^Likes tea/ })).toBeTruthy();
});

test('Activity shows three routines, and each opens on the map', async () => {
  await show(known(), '/activity');
  expect(screen.getByText('Routines')).toBeTruthy();
  expect(screen.queryByText('Friday review')).toBeNull();
  expect(screen.queryByText('Likes tea')).toBeNull();
  tall();
  await press(/Plan the week/);
  expect(screen).toHavePathname('/mind');
  expect(screen.getByText('Detail of Plan the week.')).toBeTruthy();
});

test('Activity without a copy has the way in alone', async () => {
  await show(used(), '/activity');
  expect(screen.queryByText('Routines')).toBeNull();
  await press('What Maxelle knows');
  expect(screen).toHavePathname('/mind');
});

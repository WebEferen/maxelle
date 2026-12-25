import { screen, fireEvent } from 'expo-router/testing-library';
import {
  addMessage,
  callTeam,
  createRoom,
  finishPart,
  pauseTeam,
  startPart,
  teamStopAsked,
  type Workspace,
} from '@maxelle/core';
import { open, settle } from './app';
import { fakePlatform, used } from './fake';

const working = () => {
  const room = createRoom(used(), { id: 'r', title: 'Cafe', agentIds: ['maxelle'] });
  const said = addMessage(room, 'r', { id: 'm', role: 'user', text: 'Plan it together.' });
  const asks = [
    { name: 'Mira', text: 'Work out the costs' },
    { name: 'Niko', text: 'Plan the first week' },
  ];
  const called = callTeam(
    said,
    'r',
    { asks, end: false },
    { agentId: 'maxelle', id: 't', heard: 'm', by: 'mac' },
  );
  return startPart(finishPart(called, 'r', 1), 'r', 2);
};
const show = async (workspace: Workspace) => {
  const phone = fakePlatform({ workspace });
  await open(phone.services, '/chat/r');
  return () => phone.services.store.view.workspace.rooms[0]!;
};

test('shows who works and asks the computer to pause', async () => {
  const room = await show(working());
  expect(screen.getByRole('button', { name: 'Niko is working' })).toBeTruthy();
  expect(screen.queryByLabelText('Done: Mira, Work out the costs')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Niko is working' }));
  expect(screen.getByLabelText('Done: Mira, Work out the costs')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Pause' }));
  await settle();
  expect(teamStopAsked(room())).toBe(true);
  expect(screen.getByText('Pausing the team…')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
});

test('says why the team rests and how it goes on', async () => {
  await show(pauseTeam(working(), 'r', 'Maxelle was closed.'));
  expect(screen.getByText('The team is paused')).toBeTruthy();
  expect(screen.getByText('Maxelle was closed.')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Finish here' }));
  await settle();
  expect(screen.getByText('The team did 1 part')).toBeTruthy();
});

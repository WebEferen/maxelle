import { addMessage, createRoom, setChecklist } from '@maxelle/core';
import { fireEvent, screen } from 'expo-router/testing-library';
import { open, settle } from './app';
import { fakePlatform, used } from './fake';

test('a reply shows its sources, the work in a folder and the task list of the chat', async () => {
  let workspace = used();
  const agentIds = [workspace.agents[0]!.id];
  workspace = createRoom(workspace, { id: 'trip', title: 'Trip to Rome', agentIds });
  workspace = createRoom(workspace, { id: 'r', title: 'Friday', agentIds });
  workspace = addMessage(workspace, 'r', {
    id: 'a',
    role: 'assistant',
    agentId: agentIds[0]!,
    text: 'The flight is at seven.',
    steps: [
      {
        connector: 'folder',
        connectorName: 'Folder',
        tool: 'Read 2 files',
        status: 'ok',
        detail: '',
      },
    ],
    read: { chats: [{ roomId: 'trip', title: 'Trip to Rome' }] },
  });
  workspace = setChecklist(workspace, 'r', [
    { id: 1, text: 'Compare flights', state: 'done' },
    { id: 2, text: 'Book the hotel', state: 'doing' },
  ]);
  const phone = fakePlatform({ workspace });
  await open(phone.services, '/chat/r');
  expect(screen.getByText('Read 2 files')).toBeTruthy();
  expect(screen.getByText('1 of 2 done')).toBeTruthy();
  expect(screen.getByLabelText('Now: Book the hotel')).toBeTruthy();
  await fireEvent.press(screen.getByRole('link', { name: 'Trip to Rome' }));
  await settle();
  expect(screen.getByText('Talk to ' + workspace.agents[0]!.name)).toBeTruthy();
});

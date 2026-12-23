import { screen, fireEvent } from 'expo-router/testing-library';
import {
  addMessage,
  askComputer,
  claimAsks,
  createRoom,
  endAsk,
  setAgentModel,
  type Workspace,
} from '@maxelle/core';
import { open, settle } from './app';
import { fakePlatform, used } from './fake';

jest.mock('expo-camera', () => ({
  CameraView: jest.requireActual('react-native').View,
  useCameraPermissions: () => [null, jest.fn()],
}));

const press = async (name: string) => {
  await fireEvent.press(screen.getByRole('button', { name }));
  await settle();
};
const said = (workspace = used()) =>
  addMessage(createRoom(workspace, { id: 'r', title: 'Trip', agentIds: ['maxelle'] }), 'r', {
    id: 'm',
    role: 'user',
    text: 'Plan it.',
  });
const asked = (ago = 0) => askComputer(said(), 'r', ['maxelle'], new Date(Date.now() - ago));
const show = async (workspace: Workspace, keys: Record<string, string> = {}) => {
  const phone = fakePlatform({ workspace, keys });
  await open(phone.services, '/chat/r');
  return { phone, ask: () => phone.services.store.view.workspace.rooms[0]?.messages[0]?.ask };
};

test('says which computer works on the answer', async () => {
  await show(claimAsks(asked(), { id: 'mac', name: 'MacBook' }));
  expect(screen.getByText('Working on MacBook…')).toBeTruthy();
});

test('a computer that stays silent can be given up on', async () => {
  const { ask } = await show(asked(120_000));
  expect(screen.getByText(/has not answered yet/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Answer on this phone' })).toBeNull();
  await press('Stop waiting');
  expect(ask()).toBeUndefined();
});

test('the phone takes over with its own key after a failure', async () => {
  const start = { ...said(), settings: { ...said().settings, provider: 'anthropic' } };
  const failed = endAsk(askComputer(start, 'r', ['maxelle']), 'm', 'Sign in to Claude again.');
  const { phone, ask } = await show(failed, { 'key.anthropic': 'sk-ant-test-key' });
  expect(screen.getByText('Sign in to Claude again.')).toBeTruthy();
  await press('Answer on this phone');
  expect(ask()).toBeUndefined();
  expect(phone.fetch).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Done.')).toBeTruthy();
});

test('an agent on a local model never answers through the cloud', async () => {
  const local = setAgentModel(said(), 'maxelle', { provider: 'ollama', model: 'llama3.2' });
  const start = { ...local, settings: { ...local.settings, provider: 'anthropic' } };
  const { phone } = await show(start, { 'key.anthropic': 'sk-ant-test-key' });
  await phone.services.answer('r', ['maxelle'], true);
  await settle();
  expect(phone.fetch).not.toHaveBeenCalled();
  expect(screen.getByText(/only the computer can answer/)).toBeTruthy();
});

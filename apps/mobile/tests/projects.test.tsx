import { fireEvent, screen } from 'expo-router/testing-library';
import {
  addProject,
  addWorkflow,
  beginWorkflow,
  projectOfRoom,
  saveWorkflow,
  settleRun,
  shareProject,
  type Workspace,
} from '@maxelle/core';
import { controls, heightOf, nameOf, open, settle } from './app';
import { fakePlatform, used } from './fake';

jest.mock('expo-camera', () => ({
  CameraView: jest.requireActual('react-native').View,
  useCameraPermissions: () => [null, jest.fn()],
}));

const press = async (name: string | RegExp) => {
  await fireEvent.press(screen.getByRole('button', { name }));
  await settle();
};
const project = () =>
  addProject(used(), { id: 'p', name: 'Garden', repo: 'ada/garden', branch: 'main' });
const shared = () =>
  shareProject(
    project(),
    'p',
    { id: 'mac', name: 'MacBook' },
    {
      issues: [{ number: 6, title: 'Water the beds', labels: ['bug'] }],
      pulls: [{ number: 7, title: 'Add a hose', draft: true }],
      runs: [],
    },
  );
let blocks = 0;
const workflows = (workspace = shared()) => {
  const block = () => `b${++blocks}`;
  const answer = addWorkflow(workspace, { id: 'w', projectId: 'p', preset: 'answer', block });
  const empty = addWorkflow(answer, { id: 'h', projectId: 'p', preset: 'empty', block });
  return saveWorkflow(empty, 'h', { title: 'Tidy up' });
};

/** A phone that syncs, with the models of a plan it must not use for a project. */
async function show(workspace: Workspace, path = '/project?id=p') {
  const phone = fakePlatform({ workspace, plan: true });
  await open(phone.services, path);
  return { phone, state: () => phone.services.store.view.workspace };
}

test('Code is offered on the plan only when there is a project', async () => {
  await open(fakePlatform({ workspace: used() }).services, '/plan');
  expect(screen.queryByText('Code')).toBeNull();
  await show(shared(), '/plan');
  await press(/Code/);
  await press(/^Garden, ada\/garden · On MacBook/);
  expect(screen.getByRole('header', { name: 'Issues' })).toBeTruthy();
});

test('without a share it says how to turn it on and starts nothing', async () => {
  await show(workflows(project()));
  expect(screen.getByText(/Work from your phone is off/)).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'New conversation' })).toBeNull();
  expect(screen.queryByRole('button', { name: /^Run / })).toBeNull();
});

test('a message of a project without a share is kept and goes nowhere', async () => {
  const { phone, state } = await show(project());
  const { openConversation } = jest.requireActual('../src/logic/projects');
  let roomId = '';
  await phone.services.store.update((next) => {
    const opened = openConversation(next, 'p');
    roomId = opened.roomId;
    return opened.workspace;
  });
  const { addMessage } = jest.requireActual('@maxelle/core');
  await phone.services.store.update((next) =>
    addMessage(next, roomId, { role: 'user', text: 'Go' }),
  );
  await phone.services.answer(roomId, ['maxelle']);
  await settle();
  expect(phone.fetch).not.toHaveBeenCalled();
  expect(state().rooms[0]?.messages[0]?.ask).toBeUndefined();
  expect(phone.services.replier.snapshot()[roomId]?.trouble?.text).toMatch(/Work from your phone/);
});

test('an issue goes to an agent only after Send, and always to the computer', async () => {
  const { phone, state } = await show(shared());
  await press('#6 Water the beds, bug');
  await press('Give it to an agent');
  const [room] = state().rooms;
  expect(room?.title).toBe('#6 Water the beds');
  expect(projectOfRoom(state(), room!.id)?.id).toBe('p');
  expect(room?.messages).toHaveLength(0);
  expect(screen.getByLabelText('Message').props.value).toMatch(/^Do what &.+ #6 asks for\.$/);
  await press('Send');
  expect(state().rooms[0]?.messages).toHaveLength(1);
  expect(state().rooms[0]?.messages[0]?.ask).toMatchObject({ state: 'waiting', computer: true });
  expect(state().rooms[0]?.messages[0]?.ask?.go).toBeUndefined();
  expect(state().rooms[0]?.messages[0]?.mentions).toMatchObject([{ kind: 'issue', id: 'p.6' }]);
  expect(phone.fetch).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: 'Answer on this phone' })).toBeNull();
});

test('a workflow started by hand is asked once', async () => {
  const { state } = await show(workflows());
  await press('Run Tidy up');
  expect(screen.getByText('Waiting for MacBook')).toBeTruthy();
  await press('Run Tidy up');
  expect(state().projectAsks).toMatchObject([{ workflowId: 'h', event: 'hand' }]);
});

test('a workflow that starts on issues asks which one', async () => {
  const { state } = await show(workflows());
  await press('Run Answer new issues');
  await press('#6 Water the beds');
  expect(state().projectAsks).toMatchObject([{ workflowId: 'w' }]);
});

test('what waits is shown without a way to answer, merge or close it', async () => {
  const started = beginWorkflow(workflows(), 'w', {
    event: { key: 'issue:6', kind: 'issue', number: 6, title: 'Water the beds' },
    runId: 'run',
    roomId: 'r',
    byHand: true,
  });
  await show(
    settleRun(started, 'w', 'run', {
      state: 'waiting',
      note: '',
      asks: { at: 'b', kind: 'comment', text: 'Thanks for the report.', results: {} },
    }),
  );
  expect(screen.getByText('Thanks for the report.')).toBeTruthy();
  expect(screen.getByText('Answer it on MacBook')).toBeTruthy();
  for (const control of controls()) {
    expect(nameOf(control)).not.toMatch(/merge|close|comment|approve/i);
    expect(nameOf(control)).toBeTruthy();
    expect(heightOf(control)).toBeGreaterThanOrEqual(44);
  }
});

test('conversations of a project stay out of Chats', async () => {
  const { openConversation } = jest.requireActual('../src/logic/projects');
  await show(openConversation(shared(), 'p', 'Secret garden').workspace, '/chats');
  expect(screen.queryByText('Secret garden')).toBeNull();
  expect(screen.getByText('No conversations yet')).toBeTruthy();
});

import { act, fireEvent, screen } from 'expo-router/testing-library';
import {
  addMessage,
  approvalText,
  askQuestion,
  liveMark,
  setLiveGrant,
  runQuestion,
  askControl,
  createRoom,
  judgeDecision,
  refuseDecision,
  setAct,
  signedBy,
  type MessageAct,
} from '@maxelle/core';
import { open, settle } from './app';
import { fakePlatform, used } from './fake';

const computer = { id: 'mac', name: 'Studio Mac' };
const secret = 'a'.repeat(64);
const mail: MessageAct = {
  state: 'asked',
  offer: {
    kind: 'mail',
    service: 'gmail-1',
    serviceName: 'Gmail',
    verbs: ['mail-draft', 'mail-send'],
    to: ['ana@example.com'],
    cc: [],
    subject: 'Friday',
    body: 'Three works.',
    replyTo: '',
  },
};

function waiting() {
  let workspace = createRoom(used(), { id: 'r', title: 'Ana', agentIds: ['maxelle'] });
  for (const id of ['m', 'n'])
    workspace = addMessage(workspace, 'r', {
      id,
      role: 'assistant',
      agentId: 'maxelle',
      text: 'Ready.',
    });
  workspace = setAct(workspace, 'r', 'm', mail);
  return askControl(workspace, 'r', 'n', { target: 'browser', task: 'Book a table' });
}

const press = async (name: string | RegExp) => {
  await act(async () => void fireEvent.press(screen.getByRole('button', { name })));
  await settle();
};

test('a phone the computer added answers, takes it back and hears why nothing was done', async () => {
  const phone = fakePlatform({ workspace: waiting() });
  await open(phone.services, '/');
  await press('Waiting for you, 2');
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  await act(() => phone.services.addApproval(approvalText({ computer, secret })));
  await settle();

  expect(screen.getByRole('button', { name: 'Save as draft' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy();
  await press('Send');
  // Signing is real work, which the fake clock does not move.
  expect(await screen.findByText('Waits for your computer. Keep Maxelle open there.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  await act(() => phone.services.decide('r', 'm', 'mail-send'));
  const { workspace } = phone.services.store.view;
  expect(workspace.decisions).toHaveLength(1);
  const verdict = await judgeDecision(workspace, workspace.decisions![0]!, {
    computer,
    known: await signedBy(secret, computer.id, workspace.decisions![0]!),
    has: () => true,
  });
  expect(verdict.kind).toBe('carry');

  await press('Take back');
  expect(phone.services.store.view.workspace.decisions![0]!.state).toBe('withdrawn');
  await press('Send');
  await screen.findByText('Waits for your computer. Keep Maxelle open there.');
  const { id } = phone.services.store.view.workspace.decisions![0]!;
  await act(() =>
    phone.services.store.update((state) => refuseDecision(state, id, 'The card changed.')),
  );
  await settle();
  expect(screen.getByText('The card changed.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();

  await act(() => phone.services.removeApproval('mac'));
  await settle();
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
});

test('a code that is not for approving adds nothing', async () => {
  const phone = fakePlatform({ workspace: waiting() });
  await open(phone.services, '/settings');
  await expect(phone.services.addApproval('MAXELLE-SYNC:abc')).rejects.toThrow(/approving/);
  expect(phone.services.phone.snapshot().approvers).toEqual([]);
});

test('"#" names a chat from the message field, and the message keeps what was named', async () => {
  const phone = fakePlatform({ workspace: waiting() });
  await open(phone.services, '/');
  const field = screen.getByLabelText('Message');
  await act(async () => void fireEvent.changeText(field, 'What about #an'));
  await press(/#Ana/);
  expect(screen.getByLabelText('Message').props.value).toBe('What about #Ana ');
  await press('Send');
  expect(phone.services.store.view.workspace.rooms.flatMap(({ messages }) => messages)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ mentions: [{ kind: 'chat', id: 'r', title: 'Ana' }] }),
    ]),
  );
});

test('"@" and "/" open their lists in the message field', async () => {
  const phone = fakePlatform({ workspace: waiting() });
  await open(phone.services, '/chat/r');
  const type = (text: string) =>
    act(async () => void fireEvent.changeText(screen.getByLabelText('Message'), text));
  await type('Ask @mi');
  await press(/^@Mira, /);
  expect(screen.getByLabelText('Message').props.value).toBe('Ask @Mira ');
  expect(screen.queryByRole('button', { name: /^@Mira, / })).toBeNull();

  await type('/');
  // Nothing syncs here, so nothing that only a computer can do is offered.
  expect(screen.queryByRole('button', { name: /^Use the browser/ })).toBeNull();
  await press(/^Work as a team/);
  expect(screen.getByLabelText('Message').props.value).toBe('Work on this as a team: ');

  await type('/mod');
  await press(/^Model, /);
  expect(screen.getByLabelText('Message', { includeHiddenElements: true }).props.value).toBe('');
  expect(screen.getByRole('header', { name: 'Model' })).toBeTruthy();
});

test('a question of a running task is answered from the phone, for the computer that asks', async () => {
  const workspace = askQuestion(waiting(), {
    id: 'ask-1',
    roomId: 'r',
    agentId: 'maxelle',
    text: 'Press "Pay"?',
    at: new Date().toISOString(),
    by: computer,
    ...runQuestion('approve'),
  });
  const phone = fakePlatform({ workspace });
  await open(phone.services, '/waiting');
  expect(screen.getByText('Waits for your answer on Studio Mac.')).toBeTruthy();
  await act(() => phone.services.addApproval(approvalText({ computer, secret })));
  await settle();
  await press('Allow');
  await screen.findAllByText('Waits for your computer. Keep Maxelle open there.');
  expect(phone.services.store.view.workspace.decisions![0]).toMatchObject({
    card: 'question',
    messageId: 'ask-1',
    answer: 'allow',
  });
});

test('the cloud computer is offered only to a phone a computer allowed', async () => {
  const phone = fakePlatform({ workspace: waiting() });
  await open(phone.services, '/computer');
  await act(() => phone.services.addApproval(approvalText({ computer, secret })));
  await settle();
  expect(screen.getByText('Not turned on')).toBeTruthy();
  const marks = [await liveMark(secret, computer.id)];
  await act(() => phone.services.store.update((state) => setLiveGrant(state, computer.id, marks)));
  await screen.findByText('Watch');
});

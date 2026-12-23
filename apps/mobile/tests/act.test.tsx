import { act, screen } from 'expo-router/testing-library';
import { addMessage, createRoom, setAct, type MessageAct } from '@maxelle/core';
import { open, settle } from './app';
import { fakePlatform, used } from './fake';

const service = { service: 'gmail', serviceName: 'Gmail' };
const mail: MessageAct = {
  state: 'asked',
  offer: {
    ...service,
    verbs: ['mail-draft', 'mail-send'],
    kind: 'mail',
    to: ['ana@example.com'],
    cc: [],
    subject: 'Re: Friday',
    body: 'Friday at 3 works.',
    replyTo: 'x',
  },
};

test('a prepared mail is shown whole, can only be read here and follows the computer', async () => {
  const room = createRoom(used(), { id: 'r', title: 'Ana', agentIds: ['maxelle'] });
  const said = addMessage(room, 'r', {
    id: 'm',
    role: 'assistant',
    agentId: 'maxelle',
    text: 'Ready.',
  });
  const phone = fakePlatform({ workspace: setAct(said, 'r', 'm', mail) });
  await open(phone.services, '/chat/r');
  expect(screen.getByLabelText('To: ana@example.com')).toBeTruthy();
  expect(screen.getByLabelText('Subject: Re: Friday')).toBeTruthy();
  expect(screen.getByText('Friday at 3 works.')).toBeTruthy();
  expect(screen.getByText('Waits for your answer on your computer.')).toBeTruthy();
  expect(screen.getAllByRole('button', { name: /^Send/ })).toHaveLength(1);
  const show = async (next: MessageAct) => {
    await act(() => phone.services.store.update((state) => setAct(state, 'r', 'm', next)));
    await settle();
  };
  await show({ ...mail, state: 'done', verb: 'mail-send' });
  expect(screen.getByText('Sent.')).toBeTruthy();
  await show({
    state: 'asked',
    offer: {
      ...service,
      verbs: ['event'],
      kind: 'event',
      title: 'Meeting',
      start: '2026-12-25T15:00',
      end: '2026-12-25T16:00',
      place: 'Room 2',
      guests: ['ana@example.com'],
      about: '',
    },
  });
  expect(screen.getByLabelText(/^When: Friday, .*December.*03:00 PM to 04:00 PM$/)).toBeTruthy();
  expect(screen.getByLabelText('Guests: ana@example.com')).toBeTruthy();
});

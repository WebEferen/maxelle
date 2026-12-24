import { fireEvent, screen } from 'expo-router/testing-library';
import { open, settle } from './app';
import { fakePlatform, used } from './fake';

const on = {
  state: 'on',
  label: 'ann@example.com',
  error: '',
  keys: true,
  plan: 'premium',
  syncing: false,
  last: '',
} as const;

test('the documents screen asks for syncing before there is anything to read', async () => {
  const phone = fakePlatform({ workspace: used() });
  await open(phone.services, '/documents');
  expect(screen.getByText('Turn on syncing')).toBeTruthy();
});

test('a document page without syncing shows no document', async () => {
  const phone = fakePlatform({ workspace: used() });
  await open(phone.services, '/documents/a');
  expect(screen.getByText('Turn on syncing')).toBeTruthy();
});

const plan = { id: 'a', n: 1, title: 'Plan', name: 'Plan.md', size: 3, content: 'c', version: 'v' };

test('Basic says where documents are and sells nothing', async () => {
  const phone = fakePlatform({ workspace: used() });
  const basic = { ...on, plan: 'basic' } as const;
  phone.services.cloud.snapshot = () => basic;
  await open(phone.services, '/documents');
  expect(screen.getByText('Your documents are on your computers')).toBeTruthy();
  expect(screen.queryByText(/Premium/)).toBeNull();
});

test('a change is asked of a computer, about this document', async () => {
  const phone = fakePlatform({ workspace: used() });
  phone.services.account.documents = async () => ({ documents: [plan], untrusted: 0 });
  phone.services.account.documentFile = async () => ({
    main: new TextEncoder().encode('Fly on Friday.'),
    images: [],
    anonymised: true,
  });
  phone.services.cloud.snapshot = () => on;
  await open(phone.services, '/documents/a');
  await settle();
  expect(screen.getByText('Fly on Friday.')).toBeTruthy();
  expect(screen.getByText(/real values are on your computer/)).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText(/change\?$/), 'Fly on Saturday.');
  await fireEvent.press(screen.getByText('Send to my computer'));
  await settle();
  const room = phone.services.store.view.workspace.rooms.find(({ title }) => title === 'Plan')!;
  expect(room.messages.at(-1)).toMatchObject({
    text: 'Fly on Saturday.',
    ask: { state: 'waiting', document: 'a' },
  });
  expect(screen.getByText(/Waiting for your computer/)).toBeTruthy();
});

test('the list is asked for once, not at every drawing', async () => {
  const phone = fakePlatform({ workspace: used() });
  const documents = jest.fn(async () => ({ documents: [plan], untrusted: 0 }));
  phone.services.account.documents = documents;
  phone.services.cloud.snapshot = () => on;
  await open(phone.services, '/documents');
  await settle();
  expect(screen.getByText('Plan')).toBeTruthy();
  expect(documents).toHaveBeenCalledTimes(1);
});

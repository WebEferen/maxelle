import { screen } from 'expo-router/testing-library';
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

test('a document page that cannot ask yet shows no document', async () => {
  const phone = fakePlatform({ workspace: used() });
  await open(phone.services, '/documents/a');
  expect(screen.getByText('Opening…')).toBeTruthy();
});

test('the list is asked for once, not at every drawing', async () => {
  const phone = fakePlatform({ workspace: used() });
  const documents = jest.fn(async () => ({
    documents: [
      { id: 'a', n: 1, title: 'Plan', name: 'Plan.md', size: 3, content: 'c', version: 'v' },
    ],
    untrusted: 0,
  }));
  phone.services.account.documents = documents;
  phone.services.cloud.snapshot = () => on;
  await open(phone.services, '/documents');
  await settle();
  expect(screen.getByText('Plan')).toBeTruthy();
  expect(documents).toHaveBeenCalledTimes(1);
});

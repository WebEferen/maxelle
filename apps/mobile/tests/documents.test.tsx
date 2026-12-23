import { screen } from 'expo-router/testing-library';
import { open } from './app';
import { fakePlatform, used } from './fake';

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

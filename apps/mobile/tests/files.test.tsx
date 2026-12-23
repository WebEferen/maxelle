import { act, fireEvent, screen } from 'expo-router/testing-library';
import { addMessage, answerFile, createRoom, type Workspace } from '@maxelle/core';
import { Platform } from 'react-native';
import { open, settle } from './app';
import { fakePlatform, used } from './fake';

jest.mock('react-native-webview', () => ({ WebView: jest.requireActual('react-native').View }));

const id = '00000000-0000-4000-8000-0000000000aa';
const mac = { id: 'mac', name: 'MacBook' };
const withFile = (name = 'Plan.md') =>
  addMessage(createRoom(used(), { id: 'r', title: 'Trip', agentIds: ['maxelle'] }), 'r', {
    role: 'assistant',
    agentId: 'maxelle',
    text: 'Here.',
    files: [{ id, name, size: 2400 }],
  });
const press = async (name: string | RegExp) => {
  await fireEvent.press(screen.getByRole('button', { name }));
  await settle();
};
const synced = { state: 'on', label: '', error: '', keys: true, plan: 'basic' } as const;
const view = { ...synced, syncing: false, last: '' };

async function show(workspace: Workspace, on = true) {
  const phone = fakePlatform({ workspace });
  if (on) jest.spyOn(phone.services.cloud, 'snapshot').mockReturnValue(view);
  const take = jest.spyOn(phone.services.account, 'takeFile').mockResolvedValue('QUJD');
  await open(phone.services, '/chat/r');
  const change = async (next: (state: Workspace) => Workspace) => {
    await act(() => phone.services.store.update(next));
    await settle();
  };
  const asks = () => phone.services.store.view.workspace.fileAsks ?? [];
  return { phone, take, change, asks };
}

test('asks the computer, takes the file when it is ready and opens it', async () => {
  const { phone, take, change, asks } = await show(withFile());
  await press('Get Plan.md, 2 KB');
  expect(asks()).toMatchObject([{ id, state: 'waiting' }]);
  expect(screen.getByText('Waiting for your computer')).toBeTruthy();
  await change((state) => answerFile(state, id, mac, { parts: 2 }));
  expect(take).toHaveBeenCalledWith(id, 2);
  expect(phone.bytes.get(id)).toContain('QUJD');
  expect(asks()).toEqual([]);
  await press('Open Plan.md, 2 KB');
  expect(screen.getByText('the text')).toBeTruthy();
  await press('Open in another app');
  expect(phone.services.files.share).toHaveBeenCalled();
  await change((state) => ({ ...state, rooms: [] }));
  expect(phone.bytes.size).toBe(0);
});

test('waiting can be given up', async () => {
  const { take, change, asks } = await show(withFile());
  await press('Get Plan.md, 2 KB');
  await press('Cancel Plan.md');
  expect(asks()).toEqual([]);
  await change((state) => answerFile(state, id, mac, { parts: 1 }));
  expect(take).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Get Plan.md, 2 KB' })).toBeTruthy();
});

test('says why the computer could not send it and tries again', async () => {
  const { change, asks } = await show(withFile());
  await press('Get Plan.md, 2 KB');
  await change((state) => answerFile(state, id, mac, { error: 'The file was deleted.' }));
  expect(screen.getByText('The file was deleted.')).toBeTruthy();
  await press('Try again');
  expect(asks()).toMatchObject([{ state: 'waiting' }]);
});

test('a file that got old on the service is asked for again, once', async () => {
  const { take, change, asks } = await show(withFile());
  await press('Get Plan.md, 2 KB');
  const old = new Date(Date.now() - 60 * 60_000);
  await change((state) => answerFile(state, id, mac, { parts: 1 }, old));
  expect(take).not.toHaveBeenCalled();
  expect(asks()).toMatchObject([{ state: 'waiting' }]);
});

test('a file that is gone from the service can be asked for again', async () => {
  const { take, change, asks } = await show(withFile());
  take.mockResolvedValue(undefined);
  await press('Get Plan.md, 2 KB');
  await change((state) => answerFile(state, id, mac, { parts: 1 }));
  expect(screen.getByText('The file was no longer there.')).toBeTruthy();
  expect(asks()).toEqual([]);
  await press('Try again');
  expect(asks()).toMatchObject([{ state: 'waiting' }]);
});

test('an ask that another device took stops waiting', async () => {
  const { change } = await show(withFile());
  await press('Get Plan.md, 2 KB');
  await change((state) => ({ ...state, fileAsks: [] }));
  expect(screen.getByRole('button', { name: 'Get Plan.md, 2 KB' })).toBeTruthy();
});

test('without syncing it offers the settings', async () => {
  const { asks } = await show(withFile(), false);
  await press('Get Plan.md, 2 KB');
  expect(screen.getByText(/Turn on syncing/)).toBeTruthy();
  expect(asks()).toEqual([]);
  await press('Settings');
  expect(screen).toHavePathname('/settings');
});

test('a document opens in a locked web view on iOS only', async () => {
  const { phone } = await show(withFile('Plan.pdf'));
  await act(() => phone.services.files.write({ id, name: 'Plan.pdf', size: 1 }, 'QUJD'));
  await act(() => phone.services.store.update((state) => ({ ...state })));
  Platform.OS = 'ios';
  await press(/^(Open|Get) Plan\.pdf/);
  const web = screen.getByTestId('document');
  expect(web.props.javaScriptEnabled).toBe(false);
  const allowed = (url: string) => web.props.onShouldStartLoadWithRequest({ url });
  expect(allowed(web.props.source.uri)).toBe(true);
  expect(allowed('https://example.com')).toBe(false);
  expect(allowed('file:///etc/hosts')).toBe(false);
});

test.each([
  ['Deck.maxslides', 'Deck', 'Presentation'],
  ['Board.maxcanvas', 'Board', 'Canvas'],
  ['Page.html', 'Page', 'Web page'],
])('%s is a card that opens on the computer', async (file, name, kind) => {
  const { asks } = await show(withFile(file));
  expect(screen.getByLabelText(`${name}. ${kind}. Opens on the computer`)).toBeTruthy();
  expect(screen.queryByRole('button', { name: new RegExp(`Get ${name}`) })).toBeNull();
  expect(asks()).toEqual([]);
});

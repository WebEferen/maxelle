import { newestVersion, type Workspace } from '@maxelle/core';
import { act, fireEvent, screen } from 'expo-router/testing-library';
import { Dimensions } from 'react-native';
import { tabOpen, tabWidths } from '../src/ui/tab-layout';
import { open, settle } from './app';
import { fakePlatform, used } from './fake';

const premium = {
  state: 'on',
  label: 'ann@example.com',
  error: '',
  keys: true,
  plan: 'premium',
  syncing: false,
  last: '',
} as const;

const words = (text: string) => btoa(text);

/** The editor page, stood in for: what the app sends it is kept, and it answers when told to. */
function editor() {
  const view = screen.getByTestId('editor');
  return {
    say: async (message: object) => {
      await act(async () => {
        view.props.onMessage({ nativeEvent: { data: JSON.stringify(message) } });
      });
      await settle();
    },
    view,
  };
}
const sent: { type: string; [key: string]: unknown }[] = [];
jest.mock('react-native-webview', () => {
  const { useImperativeHandle } = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    WebView: ({ ref, ...props }: { ref: unknown }) => {
      useImperativeHandle(ref, () => ({
        postMessage: (text: string) => sent.push(JSON.parse(text)),
        reload: () => {},
      }));
      return <View {...props} />;
    },
  };
});
jest.mock('expo-asset', () => ({
  Asset: {
    fromModule: () => ({ downloadAsync: async () => ({ localUri: 'file:///editor.html' }) }),
  },
}));
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: async () => ({
    canceled: false,
    assets: [{ uri: 'file:///picked#' + btoa('Old notes'), name: 'Notes.md', size: 9 }],
  }),
}));

beforeEach(() => sent.splice(0));

const documents = (workspace: Workspace) => workspace.documents ?? [];
const press = async (name: string | RegExp) => {
  await fireEvent.press(screen.getByRole('button', { name }));
  await settle();
};
const saved = (text: string, ending = 'md') => ({
  type: 'saved',
  data: words(text),
  ending,
  images: [],
});

test('documents are in the bar, and six tabs fit a narrow phone', async () => {
  const phone = fakePlatform({ workspace: used() });
  await open(phone.services);
  await fireEvent.press(screen.getByRole('tab', { name: 'Documents' }));
  await settle();
  expect(screen.getByText('No documents yet')).toBeTruthy();
  const inner = 360 - 38;
  const widths = tabWidths(inner, 6, [3]);
  expect(Math.min(...widths)).toBeGreaterThanOrEqual(44);
  expect(widths[3]).toBeGreaterThan(100);
  expect(widths[3]).toBeLessThanOrEqual(tabOpen);
  expect(widths.reduce((sum, width) => sum + width)).toBeCloseTo(inner);
  expect(Dimensions.get('window').width).toBeGreaterThan(0);
});

test('every kind can be made, without syncing or a plan', async () => {
  const phone = fakePlatform({ workspace: used() });
  await open(phone.services, '/documents');
  await press('New document');
  for (const name of ['Document', 'Spreadsheet', 'Presentation', 'Canvas', 'Web page', 'Text'])
    expect(screen.getByRole('button', { name: new RegExp(`^${name},`) })).toBeTruthy();
  expect(screen.getByRole('button', { name: /^Open a file/ })).toBeTruthy();
  expect(screen.queryByText(/Premium/)).toBeNull();
});

test('a new document is written, renamed and deleted on the phone', async () => {
  const phone = fakePlatform({ workspace: used() });
  await open(phone.services, '/documents');
  await press('New document');
  await press(/^Text,/);
  await editor().say({ type: 'ready' });
  expect(sent.at(-1)).toMatchObject({ type: 'open', kind: 'text', data: null, importing: false });
  await editor().say(saved(''));
  await editor().say({ type: 'opened', choices: [] });
  await editor().say({ type: 'dirty' });
  await editor().say(saved('Fly on Friday.'));
  const stored = () => documents(phone.services.store.view.workspace);
  expect(stored()).toHaveLength(1);
  expect(stored()[0]!.title).toBe('Untitled text');
  expect(await phone.platform.files.base64(newestVersion(stored()[0]!).file)).toBe(
    words('Fly on Friday.'),
  );

  await press('Document options');
  await press('Rename');
  await fireEvent.changeText(screen.getByLabelText('Title'), 'Trip');
  await press('Save the title');
  expect(stored()[0]!.title).toBe('Trip');

  await press('Document options');
  await press('Delete');
  expect(stored()).toHaveLength(1);
  await press('Delete this document');
  expect(stored()).toHaveLength(0);
  expect(phone.services.store.view.workspace.deletedDocuments).toHaveLength(1);
  expect(screen.getByText('Recently deleted')).toBeTruthy();
  await press('Restore');
  expect(stored()).toHaveLength(1);
});

const slides = [
  { id: 'pptx', label: 'PowerPoint' },
  { id: 'pdf', label: 'PDF' },
  { id: 'png', label: 'PNG pictures' },
];

test('a document is exported as what the editor offers, and the file is handed on', async () => {
  const phone = fakePlatform({ workspace: used() });
  await open(phone.services, '/documents');
  await press('New document');
  await press(/^Presentation,/);
  await editor().say({ type: 'ready' });
  await editor().say(saved('{}', 'maxslides'));
  // Nothing is offered before the editor has the document open.
  await press('Document options');
  expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
  await editor().say({ type: 'opened', choices: slides });
  await press('Export');
  for (const { label } of slides) expect(screen.getByRole('button', { name: label })).toBeTruthy();

  await press('PDF');
  expect(sent.at(-1)).toEqual({ type: 'export', format: 'pdf', title: 'Untitled presentation' });
  expect(screen.getByText('Making the PDF…')).toBeTruthy();
  await press('Document options');
  expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
  await press('Close');

  await editor().say({ type: 'exported', name: 'Untitled presentation.pdf', data: words('%PDF') });
  expect(screen.queryByText('Making the PDF…')).toBeNull();
  expect(phone.platform.files.share).toHaveBeenCalledWith(
    expect.objectContaining({ name: 'Untitled presentation.pdf', size: 4 }),
  );
});

test('an export that fails is said, also when the editor starts again', async () => {
  const phone = fakePlatform({ workspace: used() });
  await open(phone.services, '/documents');
  await press('New document');
  await press(/^Presentation,/);
  await editor().say({ type: 'ready' });
  await editor().say(saved('{}', 'maxslides'));
  await editor().say({ type: 'opened', choices: slides });

  await press('Document options');
  await press('Export');
  await press('PNG pictures');
  await editor().say({ type: 'export-failed', message: 'The picture could not be made.' });
  expect(screen.getByText('The export failed. The picture could not be made.')).toBeTruthy();
  expect(screen.queryByText(/^Making the/)).toBeNull();

  await press('Document options');
  await press('Export');
  await press('PowerPoint');
  await editor().say({ type: 'ready' });
  expect(screen.getByText('The export failed. Try again.')).toBeTruthy();
  expect(phone.platform.files.share).not.toHaveBeenCalled();
});

test('a file of the phone is opened in the editor of its kind', async () => {
  const phone = fakePlatform({ workspace: used() });
  await open(phone.services, '/documents');
  await press('New document');
  await press(/^Open a file/);
  await editor().say({ type: 'ready' });
  expect(sent.at(-1)).toMatchObject({
    type: 'open',
    kind: 'text',
    name: 'Notes.md',
    data: words('Old notes'),
    importing: true,
  });
  await editor().say(saved('Old notes'));
  expect(documents(phone.services.store.view.workspace)[0]!.title).toBe('Notes');
});

test('a saved document opens with what it holds, and a change is asked of a computer', async () => {
  const phone = fakePlatform({ workspace: used() });
  const { id } = await (async () => {
    await phone.services.start();
    return phone.services.documents.save('a', {
      data: words('Fly on Friday.'),
      ending: 'md',
      images: [],
      base: undefined,
      title: 'Plan',
    });
  })();
  phone.services.cloud.snapshot = () => premium;
  await open(phone.services, `/documents/${id}`);
  await editor().say({ type: 'ready' });
  expect(sent.at(-1)).toMatchObject({
    type: 'open',
    data: words('Fly on Friday.'),
    name: 'Plan.md',
  });
  await press('Document options');
  await press('Ask an agent');
  await fireEvent.changeText(screen.getByLabelText(/change\?$/), 'Fly on Saturday.');
  await fireEvent.press(screen.getByText('Send to my computer'));
  await settle();
  const { workspace } = phone.services.store.view;
  const room = workspace.rooms.find(({ title }) => title === 'Plan')!;
  expect(room.messages.at(-1)).toMatchObject({
    text: 'Fly on Saturday.',
    ask: { state: 'waiting', document: 'a' },
  });
  expect(documents(workspace)[0]!.roomId).toBe(room.id);
  expect(screen.getByText(/Waiting for your computer/)).toBeTruthy();
});

test('the editor page is loaded from the app and is sent nowhere', async () => {
  const phone = fakePlatform({ workspace: used() });
  await open(phone.services, '/documents');
  await press('New document');
  await press(/^Canvas,/);
  const { view } = editor();
  expect(view.props.source).toEqual({ uri: 'file:///editor.html' });
  expect(view.props.onShouldStartLoadWithRequest({ url: 'https://example.com' })).toBe(false);
  expect(view.props.onShouldStartLoadWithRequest({ url: 'file:///etc/hosts' })).toBe(false);
  expect(view.props.onShouldStartLoadWithRequest({ url: 'file:///editor.html' })).toBe(true);
  expect(view.props.allowUniversalAccessFromFileURLs).toBe(false);
});

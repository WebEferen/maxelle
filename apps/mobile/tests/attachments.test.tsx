import { act, fireEvent, screen } from 'expo-router/testing-library';
import { Linking } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { addPicked, attachmentLimits } from '../src/logic/attachments';
import { streamReply, type ProviderId } from '../src/logic/provider';
import { open, settle } from './app';
import { fakePlatform, sample } from './fake';

jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(),
}));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('expo-image-manipulator', () => ({
  ImageManipulator: { manipulate: jest.fn() },
  SaveFormat: { JPEG: 'jpeg' },
}));

const press = async (name: string | RegExp) => {
  await fireEvent.press(screen.getByRole('button', { name }));
  await settle();
};
const picture = {
  uri: 'file:///tmp/cat.jpg',
  fileName: 'cat.jpg',
  fileSize: 2000,
  mimeType: 'image/jpeg',
  width: 800,
  height: 600,
};
const inChat = () => fakePlatform({ workspace: sample(), keys: { 'key.anthropic': 'sk-test' } });
const pickPhoto = () =>
  jest
    .mocked(ImagePicker.launchImageLibraryAsync)
    .mockResolvedValue({ canceled: false, assets: [picture] } as never);

describe('the plus button', () => {
  test('opens a menu that closes again', async () => {
    await open(inChat().services, '/chat/r1');
    await press('Add to the message');
    for (const name of ['Photos', 'Camera', 'Files', 'Mention an agent', 'Add to plan'])
      expect(screen.getByRole('button', { name })).toBeTruthy();
    await fireEvent.press(
      screen.getByRole('button', { name: 'Close', includeHiddenElements: true }),
    );
    await settle();
    expect(screen.queryByRole('button', { name: 'Photos' })).toBeNull();
  });

  test('puts a mention into the message', async () => {
    await open(inChat().services, '/chat/r1');
    await press('Add to the message');
    await press('Mention an agent');
    await press(/^Maxelle, /);
    expect(screen.getByLabelText('Message').props.value).toBe('@Maxelle ');
  });

  test('changes the model the phone uses', async () => {
    const phone = inChat();
    await open(phone.services, '/chat/r1');
    await press('Add to the message');
    await press(/^Model, /);
    await press('Anthropic');
    expect(phone.services.store.view.workspace.settings.provider).toBe('anthropic');
  });

  test('says when the camera is refused and offers the settings', async () => {
    jest
      .mocked(ImagePicker.requestCameraPermissionsAsync)
      .mockResolvedValue({ granted: false } as never);
    const settings = jest.spyOn(Linking, 'openSettings').mockResolvedValue();
    await open(inChat().services, '/chat/r1');
    await press('Add to the message');
    await press('Camera');
    expect(screen.getByText(/may not use the camera/)).toBeTruthy();
    await press('Open settings');
    expect(settings).toHaveBeenCalled();
    expect(ImagePicker.launchCameraAsync).not.toHaveBeenCalled();
  });
});

describe('attachments', () => {
  test('a photo can be removed, or sent without any words', async () => {
    pickPhoto();
    const phone = inChat();
    await open(phone.services, '/chat/r1');
    await act(() => phone.services.useProvider('anthropic'));
    await press('Add to the message');
    await press('Photos');
    await press('Remove cat.jpg');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await press('Add to the message');
    await press('Photos');
    await press('Send');

    const sent = phone.services.store.view.workspace.rooms[0]!.messages.at(-2)!;
    expect(sent.files).toEqual([{ id: expect.any(String), name: 'cat.jpg', size: 2000 }]);
    expect(screen.getByRole('button', { name: 'Open cat.jpg' })).toBeTruthy();
    expect(screen.getByText('Files stay on the device they were added on')).toBeTruthy();
    expect(phone.stored.get('workspace')).not.toMatch(/file:|QUJD|base64/);
    const [, init] = phone.fetch.mock.calls.at(-1) as unknown as [string, { body: string }];
    expect(JSON.parse(init.body).messages.at(-1).content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } },
    ]);

    await press('Open cat.jpg');
    await press('Close the picture');
    expect(screen.queryByRole('button', { name: 'Close the picture' })).toBeNull();

    await act(() => phone.services.store.update((workspace) => ({ ...workspace, rooms: [] })));
    expect(phone.bytes.size).toBe(0);
  });

  test('a file that is too large is named', async () => {
    jest.mocked(DocumentPicker.getDocumentAsync).mockResolvedValue({
      canceled: false,
      assets: [{ uri: 'file:///big.pdf', name: 'big.pdf', size: attachmentLimits.bytes + 1 }],
    } as never);
    await open(inChat().services, '/chat/r1');
    await press('Add to the message');
    await press('Files');
    expect(screen.getByText('big.pdf is larger than 5 MB.')).toBeTruthy();
  });

  test('keeps to the count and the kinds', () => {
    const file = (name: string) => ({ uri: name, name, size: 1 });
    const many = addPicked(
      [],
      Array.from({ length: 6 }, (_, index) => file(`${index}.pdf`)),
    );
    expect(many.files).toHaveLength(5);
    expect(many.problem).toMatch('5 files');
    expect(addPicked([], [file('a.docx')]).problem).toMatch('cannot be sent');
  });
});

describe('what the providers receive', () => {
  const content = [
    { type: 'image' as const, mediaType: 'image/png', data: 'QUJD' },
    { type: 'pdf' as const, name: 'a.pdf', data: 'REVG' },
    { type: 'text' as const, text: 'Look' },
  ];
  const send = async (provider: ProviderId, status = 400) => {
    const fetch = jest.fn(async () => ({ ok: false, status }) as Response);
    const error = await streamReply(
      { provider, model: 'm', key: 'k', system: 's', messages: [{ role: 'user', content }] },
      { fetch },
    ).catch((reason: Error) => reason.message);
    const [, init] = fetch.mock.calls[0] as unknown as [string, { body: string }];
    return { error, sent: JSON.parse(init.body).messages.at(-1).content };
  };

  test('OpenAI', async () => {
    const { sent, error } = await send('openai');
    expect(sent).toEqual([
      { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } },
      { type: 'file', file: { filename: 'a.pdf', file_data: 'data:application/pdf;base64,REVG' } },
      { type: 'text', text: 'Look' },
    ]);
    expect(error).toMatch('may not take these files');
  });

  test('Anthropic', async () => {
    const { sent } = await send('anthropic');
    expect(sent).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } },
      {
        type: 'document',
        source: { type: 'base64', media_type: 'application/pdf', data: 'REVG' },
        title: 'a.pdf',
      },
      { type: 'text', text: 'Look' },
    ]);
  });
});

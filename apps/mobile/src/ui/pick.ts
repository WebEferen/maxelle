import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { attachmentLimits, type Picked } from '../logic/attachments';

const longest = 2048;

interface Photo {
  uri: string;
  width?: number;
  height?: number;
  fileName?: string | null | undefined;
  fileSize?: number | undefined;
  mimeType?: string | undefined;
}

function sizeOf(uri: string): number {
  try {
    return new File(uri).size;
  } catch {
    return 0;
  }
}

/** Large photos and formats the models do not read become a smaller JPEG. */
async function photo(asset: Photo): Promise<Picked> {
  const { uri, width = 0, height = 0, mimeType = '' } = asset;
  const size = asset.fileSize ?? sizeOf(uri);
  const stem = (asset.fileName ?? 'Photo').replace(/\.[a-z0-9]+$/i, '');
  const kind = /^image\/(jpeg|png|webp|gif)$/.exec(mimeType)?.[1];
  const small = Math.max(width, height) <= longest && size <= attachmentLimits.bytes;
  if (kind === 'gif' || (kind && small))
    return { uri, name: `${stem}.${kind === 'jpeg' ? 'jpg' : kind}`, size };
  const context = ImageManipulator.manipulate(uri);
  if (!small) context.resize(height > width ? { height: longest } : { width: longest });
  const image = await context.renderAsync();
  const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.8 });
  return { uri: saved.uri, name: stem + '.jpg', size: sizeOf(saved.uri) };
}

const chosen = async (result: ImagePicker.ImagePickerResult) => {
  const found: Picked[] = [];
  for (const asset of result.canceled ? [] : result.assets) found.push(await photo(asset));
  return found;
};

/** The system picker shows the library, so the app needs no permission for it. */
export async function pickPhotos(room: number): Promise<Picked[]> {
  return chosen(
    await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit: Math.max(1, room),
      preferredAssetRepresentationMode:
        'compatible' as ImagePicker.UIImagePickerPreferredAssetRepresentationMode,
    }),
  );
}

/** `undefined` when the person does not allow the camera. */
export async function takePhoto(): Promise<Picked[] | undefined> {
  const { granted } = await ImagePicker.requestCameraPermissionsAsync();
  if (!granted) return undefined;
  return chosen(await ImagePicker.launchCameraAsync({ mediaTypes: ['images'] }));
}

export async function pickFiles(): Promise<Picked[]> {
  const result = await DocumentPicker.getDocumentAsync({
    type: ['application/pdf', 'text/*', 'image/*'],
    multiple: true,
    base64: false,
  });
  const found: Picked[] = [];
  for (const { uri, name, size, mimeType } of result.canceled ? [] : result.assets)
    found.push(
      mimeType?.startsWith('image/')
        ? await photo({ uri, fileName: name, fileSize: size, mimeType })
        : { uri, name, size: size ?? sizeOf(uri) },
    );
  return found;
}

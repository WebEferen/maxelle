import type { MessageFile } from '@maxelle/core';
import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import type { FileStore } from '../logic/attachments';

const folder = (id: string) => new Directory(Paths.document, 'attachments', id);
const found = ({ id, name }: MessageFile) => {
  const file = new File(folder(id), name);
  return file.exists ? file : null;
};

export const files: FileStore = {
  id: () => randomUUID(),
  async keep(file, uri) {
    folder(file.id).create({ intermediates: true, idempotent: true });
    await new File(uri).copy(new File(folder(file.id), file.name));
  },
  base64: async (file) => (await found(file)?.base64()) ?? null,
  text: async (file) => (await found(file)?.text()) ?? null,
  uri: (file) => found(file)?.uri ?? null,
  remove(ids) {
    for (const id of ids) if (folder(id).exists) folder(id).delete();
  },
};

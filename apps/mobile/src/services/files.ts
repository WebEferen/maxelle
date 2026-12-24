import { fileKind, fileTypes, type MessageFile } from '@maxelle/core';
import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import type { FileStore } from '../logic/attachments';

/** Made by Export only, so they are not among the kinds of attached files. */
const exported: Record<string, string> = { svg: 'image/svg+xml', zip: 'application/zip' };
const mimeType = (name: string) => {
  const kind = fileKind(name);
  return kind ? fileTypes[kind] : (exported[name.slice(name.lastIndexOf('.') + 1)] ?? 'text/plain');
};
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
  find(id) {
    const held = folder(id).exists ? folder(id).list()[0] : undefined;
    return held instanceof File ? { id, name: held.name, size: held.size } : null;
  },
  async write(file, data) {
    folder(file.id).create({ intermediates: true, idempotent: true });
    const kept = new File(folder(file.id), file.name);
    kept.create({ overwrite: true });
    kept.write(data, { encoding: 'base64' });
  },
  async share(file) {
    const uri = found(file)?.uri;
    if (!uri || !(await Sharing.isAvailableAsync()))
      throw new Error('This phone cannot hand the file to another app.');
    await Sharing.shareAsync(uri, { mimeType: mimeType(file.name) });
  },
  remove(ids) {
    for (const id of ids) if (folder(id).exists) folder(id).delete();
  },
};

import { fileKind, fileTypes } from '@maxelle/core';
import type { FileStore } from '../logic/attachments';

/** The browser preview keeps files only while the page is open. */
const kept = new Map<string, { name: string; url: string; blob: Blob }>();

const asUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

export const files: FileStore = {
  id: () => crypto.randomUUID(),
  async keep(file, uri) {
    const blob = await (await fetch(uri)).blob();
    kept.set(file.id, { name: file.name, url: await asUrl(blob), blob });
  },
  base64: async (file) => kept.get(file.id)?.url.split(',')[1] ?? null,
  text: async (file) => (await kept.get(file.id)?.blob.text()) ?? null,
  uri: (file) => kept.get(file.id)?.url ?? null,
  find(id) {
    const held = kept.get(id);
    return held ? { id, name: held.name, size: held.blob.size } : null;
  },
  async write(file, data) {
    const url = `data:${fileTypes[fileKind(file.name) ?? 'txt']};base64,${data}`;
    kept.set(file.id, { name: file.name, url, blob: await (await fetch(url)).blob() });
  },
  async share(file) {
    const link = document.createElement('a');
    link.href = kept.get(file.id)?.url ?? '';
    link.download = file.name;
    link.click();
  },
  remove(ids) {
    for (const id of ids) kept.delete(id);
  },
};

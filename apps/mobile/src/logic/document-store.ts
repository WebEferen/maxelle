/**
 * Documents of this phone for the sync engine, after packages/runtime/documents.ts of the desktop.
 * Nothing is changed in the workspace here: what arrived is written to new files and listed, for
 * the app to apply and then keep.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import {
  deletedUntil,
  fileName,
  type DocumentChange,
  type MessageFile,
  type SyncedDocument,
} from '@maxelle/core';
import { bundleHead, readBundle } from '../../../../packages/sync/bundle.js';
import { documentBytes } from '../../../../packages/sync/chunks.js';
import type { DocumentStore } from '../../../../packages/sync/documents.js';
import type { FileStore } from './attachments.js';
import { base64 } from './scene.js';

type Bytes = Uint8Array<ArrayBuffer>;

export const fromBase64 = (data: string): Bytes => {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at);
  return bytes;
};
const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

export async function keepBytes(
  files: FileStore,
  name: string,
  data: Uint8Array,
  id = files.id(),
): Promise<MessageFile> {
  const file = { id, name: fileName(name) || 'Document', size: data.length };
  await files.write(file, base64(data));
  return file;
}

async function bytesOf(files: FileStore, id: string): Promise<{ file: MessageFile; data: Bytes }> {
  const file = files.find(id);
  const data = file && (await files.base64(file));
  if (!file || data === null) throw new Error('A file of this document is missing.');
  return { file, data: fromBase64(data) };
}

/** Sizes and hashes by what the content is made of. A file never changes under its id. */
export type Hashes = Map<string, { size: number; hash: string }>;

export function documentStore(
  files: FileStore,
  documents: readonly SyncedDocument[],
  /** Told of every new file at once, so that it is remembered even if the app stops here. */
  making: (file: string) => Promise<void>,
  parts: Map<string, Bytes[]>,
  hashes: Hashes,
) {
  const current = new Map(documents.map((document) => [document.id, document]));
  const changes: DocumentChange[] = [];
  /** The bytes of a copy, which are those of the document before something else took its place. */
  const copies = new Map<string, Bytes>();
  let last: { id: string; data: Bytes } | undefined;

  /** The bytes that travel for a document, put together the way the desktop does it. */
  async function content(document: SyncedDocument): Promise<Bytes> {
    const { id, file, images = [], access, anonymised, source } = document;
    const copied = copies.get(id);
    if (copied) return copied;
    if (last?.id === id) return last.data;
    const main = await bytesOf(files, file.id);
    let data = main.data;
    if (images.length || access || anonymised || source) {
      const pictures = [];
      for (const picture of images) pictures.push(await bytesOf(files, picture));
      const head = bundleHead({
        ...(access ? { access } : {}),
        ...(anonymised ? { anonymised } : {}),
        ...(source ? { source } : {}),
        main: data.length,
        images: pictures.map(({ file, data }, at) => ({
          id: images[at]!,
          name: file.name,
          size: data.length,
        })),
      });
      const all = [head, data, ...pictures.map((picture) => picture.data)];
      data = new Uint8Array(all.reduce((size, part) => size + part.length, 0));
      let at = 0;
      for (const part of all) {
        data.set(part, at);
        at += part.length;
      }
    }
    last = { id, data };
    return data;
  }

  async function adopt(name: string, data: Uint8Array, id?: string): Promise<MessageFile> {
    const fresh = id ?? files.id();
    await making(fresh);
    return keepBytes(files, name, data, fresh);
  }
  /** Makes the files of what arrived: the document, and the pictures not here yet. */
  async function unpack(name: string, data: Bytes) {
    const bundle = readBundle(data);
    if (!bundle) return { file: await adopt(name, data) };
    if (data.length > documentBytes) throw new Error('This document could not be read.');
    const { main, images, ...about } = bundle;
    for (const picture of images)
      if (!files.find(picture.id)) await adopt(picture.name, picture.data, picture.id);
    const file = await adopt(name, main);
    return { file, ...about, ...(images.length ? { images: images.map(({ id }) => id) } : {}) };
  }
  function put(id: string, title: string, held: Omit<SyncedDocument, 'id' | 'title'>): void {
    const { file, images, access, anonymised, source } = held;
    const extras = {
      ...(images ? { images } : {}),
      ...(access ? { access } : {}),
      ...(anonymised ? { anonymised } : {}),
      ...(source ? { source } : {}),
    };
    current.set(id, { id, title, file, ...extras });
    last = undefined;
    changes.push({ kind: 'write', id, title, file: file as MessageFile, ...extras });
  }

  const store: DocumentStore = {
    async list() {
      const listed = [];
      for (const document of current.values()) {
        const { id, title, file, stays, at, by, roomId, images = [] } = document;
        const held = {
          id,
          title,
          ...(stays ? { stays } : {}),
          ...(at ? { at, by: by ?? '' } : {}),
          ...(roomId ? { roomId } : {}),
        };
        const { access, anonymised, source } = document;
        const made = JSON.stringify([file.id, images, access, anonymised, source]);
        try {
          let known = hashes.get(made);
          // The files are looked for every time: a missing one is not a deleted document.
          if (!known || [file.id, ...images].some((part) => !files.find(part))) {
            const data = await content(document);
            known = { size: data.length, hash: hex(sha256(data)) };
            hashes.set(made, known);
          }
          listed.push({ ...held, name: file.name, ...known });
        } catch {
          listed.push({ ...held, name: file.name, size: 0, hash: '', unreadable: true });
        }
      }
      return listed;
    },
    async read(id, offset, length) {
      return (await content(current.get(id)!)).slice(offset, offset + length);
    },
    async part(key) {
      let held = parts.get(key);
      if (!held) parts.set(key, (held = []));
      const all = held;
      const size = () => all.reduce((sum, part) => sum + part.length, 0);
      return {
        size: async () => size(),
        // Only whole chunks are ever cut off.
        async truncate(length) {
          while (all.length && size() > length) all.pop();
        },
        append: async (bytes) => void all.push(bytes.slice()),
      };
    },
    async write({ id, title, name }, key) {
      const chunks = parts.get(key) ?? [];
      const data = new Uint8Array(chunks.reduce((sum, part) => sum + part.length, 0));
      let at = 0;
      for (const chunk of chunks) {
        data.set(chunk, at);
        at += chunk.length;
      }
      put(id, title, await unpack(name, data));
      parts.delete(key);
    },
    async copy(from, { id, title }) {
      if (current.has(id)) return;
      const held = current.get(from)!;
      copies.set(id, await content(held));
      put(id, title, held);
    },
    async rename(id, title, name) {
      const held = current.get(id)!;
      if (held.file.name !== name) {
        const { data } = await bytesOf(files, held.file.id);
        return put(id, title, { ...held, file: await adopt(name, data) });
      }
      current.set(id, { ...held, title });
      changes.push({ kind: 'rename', id, title });
    },
    async remove(id) {
      current.delete(id);
      changes.push({ kind: 'remove', id, keepUntil: deletedUntil() });
    },
  };
  return { store, changes };
}

/** The documents kept on this phone, in the same shape and with the same rules as on a computer. */
import {
  addDocument,
  fileLimits,
  fileName,
  newestVersion,
  purgeDocuments,
  renameDocument,
  restoreDocument,
  saveVersion,
  trashDocument,
  type WorkDocument,
  type Workspace,
} from '@maxelle/core';
import type { FileStore } from './attachments.js';
import { fromBase64, keepBytes } from './document-store.js';
import { kindOfName } from './new-documents.js';
import type { EditorPicture } from './editor-bridge.js';
import type { PhoneStore } from './store.js';

export interface Edit {
  /** Base64 of the file. */
  data: string;
  ending: string;
  images: EditorPicture[];
  /** The file the writing started from, or nothing for a new document. */
  base: string | undefined;
  /** For a new document. */
  title: string;
}

const found = (workspace: Workspace, id: string): WorkDocument | undefined =>
  workspace.documents?.find((document) => document.id === id);

export function createDocuments(store: PhoneStore, files: FileStore) {
  /** Files chosen on this phone that the editor has not read yet. */
  const brought = new Map<string, { name: string; data: string }>();
  return {
    async bring(id: string, picked: { uri: string; name: string; size?: number | undefined }) {
      const name = fileName(picked.name);
      if (!kindOfName(name)) throw new Error('Maxelle cannot open this kind of file.');
      if ((picked.size ?? 0) > fileLimits.bytes) throw new Error(`${name} is larger than 20 MB.`);
      const file = { id: files.id(), name, size: picked.size ?? 0 };
      await files.keep(file, picked.uri);
      const data = await files.base64(file);
      files.remove([file.id]);
      if (data === null) throw new Error('This file could not be read.');
      brought.set(id, { name, data });
    },
    brought: (id: string) => brought.get(id),
    /** The list can arrive before the file. `fetch` brings it, and is asked at most three times. */
    async arrive(id: string, fetch: () => Promise<void>): Promise<boolean> {
      const here = async () => {
        const document = found(store.view.workspace, id);
        return !document || (await files.base64(newestVersion(document).file)) !== null;
      };
      for (let tries = 0; tries < 3 && !(await here()); tries++) await fetch();
      return here();
    },
    /** The newest version and its pictures, as the editor takes them. */
    async content(id: string) {
      const document = found(store.view.workspace, id);
      if (!document) throw new Error('This document is no longer here.');
      const { file } = newestVersion(document);
      const data = await files.base64(file);
      if (data === null) throw new Error('The file of this document is missing on this phone.');
      const images: EditorPicture[] = [];
      for (const picture of document.images ?? []) {
        const held = files.find(picture);
        const bytes = held && (await files.base64(held));
        if (held && bytes !== null) images.push({ id: picture, name: held.name, data: bytes });
      }
      return { file, data, images };
    },
    /**
     * Keeps what the editor wrote, and gives where it went. When the document became something else
     * meanwhile, or is gone, the words go into a copy so neither side is lost.
     */
    async save(id: string, edit: Edit): Promise<{ id: string; file: string }> {
      const before = found(store.view.workspace, id);
      const moved =
        edit.base !== undefined && (!before || newestVersion(before).file.id !== edit.base);
      const title = moved
        ? `${(before?.title ?? edit.title).slice(0, 90)} (copy from Phone)`
        : (before?.title ?? edit.title);
      const pictures: string[] = [];
      for (const { id: picture, name, data } of edit.images) {
        await keepBytes(files, name, fromBase64(data), picture);
        pictures.push(picture);
      }
      const file = await keepBytes(
        files,
        fileName(`${title}.${edit.ending}`) || `Document.${edit.ending}`,
        fromBase64(edit.data),
      );
      const target = moved ? files.id() : id;
      brought.delete(id);
      await store.update((workspace) => {
        const known = found(workspace, target);
        if (!known) {
          const all = [...new Set([...(before?.images ?? []), ...pictures])];
          const added = addDocument(workspace, {
            id: target,
            title,
            roomId: '',
            file,
            images: all,
          });
          const { anonymised, access, source } = before ?? {};
          // A copy of a document with hidden details is one too, and is read by the same agents.
          return {
            ...added,
            documents: added.documents!.map((document) =>
              document.id === target
                ? {
                    ...document,
                    ...(anonymised ? { anonymised } : {}),
                    ...(access ? { access } : {}),
                    ...(source === undefined ? {} : { source }),
                  }
                : document,
            ),
          };
        }
        const next = saveVersion(workspace, target, file);
        return pictures.length
          ? {
              ...next,
              documents: next.documents!.map((document) =>
                document.id === target
                  ? { ...document, images: [...(document.images ?? []), ...pictures] }
                  : document,
              ),
            }
          : next;
      });
      return { id: target, file: file.id };
    },
    async rename(id: string, title: string): Promise<void> {
      if (title.trim()) await store.update((workspace) => renameDocument(workspace, id, title));
    },
    /** To Recently deleted, where it waits for 30 days. */
    async remove(id: string): Promise<void> {
      await store.update((workspace) => trashDocument(workspace, id));
    },
    async restore(id: string): Promise<void> {
      await store.update((workspace) => restoreDocument(workspace, id));
    },
    /** For good: one, or all that waited long enough. */
    async purge(id?: string): Promise<void> {
      await store.update((workspace) => {
        const { state, purged } = purgeDocuments(workspace, { id });
        return purged.length ? state : workspace;
      });
    },
  };
}
export type Documents = ReturnType<typeof createDocuments>;

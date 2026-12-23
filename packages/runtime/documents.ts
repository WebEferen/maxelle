/**
 * Documents of this computer for the sync engine. Nothing is changed in the workspace here: what
 * arrived is written to new files and listed, for the app to apply and then keep.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile, open, readdir, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { MessageFile } from '../core/files.js';
import { isObject } from '../integrations/contracts.js';
import { ApiError } from '../integrations/errors.js';
import { cloud } from '../sync/cloud.js';
import type { DocumentStore, DocumentTransport } from '../sync/documents.js';
import type { Files } from './files.js';

export type DocumentFiles = Pick<Files, 'locate' | 'scratch' | 'adopt'>;
export interface SyncedDocument {
  id: string;
  title: string;
  /** The newest version. */
  file: { id: string; name: string };
  stays?: boolean;
}
export type DocumentChange =
  | { kind: 'write'; id: string; title: string; file: MessageFile }
  | { kind: 'rename'; id: string; title: string }
  /** Deleted on another device. The app keeps it, and its files, until `keepUntil`. */
  | { kind: 'remove'; id: string; keepUntil: string };

const day = 24 * 60 * 60_000;
const recentlyDeletedDays = 30;
const moveMs = 10 * 60_000;

const invalid = () => new ApiError(400, 'The documents could not be read.');
const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(value);

/** Ids the app names, as `[{ id }]` or plain. Nothing given means none. */
export function namedIds(value: unknown, most = 10_000): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > most) throw invalid();
  return value.map((entry: unknown) => {
    const id = isObject(entry) ? entry.id : entry;
    if (!isId(id)) throw invalid();
    return id;
  });
}

export function syncedDocuments(value: unknown): SyncedDocument[] {
  if (!Array.isArray(value) || value.length > 1000) throw invalid();
  return value.map((entry: unknown) => {
    const { id, title, file, stays } = isObject(entry) ? entry : {};
    if (
      !isId(id) ||
      typeof title !== 'string' ||
      !isObject(file) ||
      typeof file.id !== 'string' ||
      typeof file.name !== 'string'
    )
      throw invalid();
    return {
      id,
      title: title.slice(0, 120),
      file: { id: file.id, name: file.name },
      // Anything unclear stays here.
      ...(stays === undefined || stays === false ? {} : { stays: true }),
    };
  });
}

/** Downloads nobody finished in a day are not worth keeping. */
export async function clearDownloads(files: DocumentFiles): Promise<void> {
  const folder = dirname(await files.scratch('any'));
  for (const name of await readdir(folder)) {
    const path = join(folder, name);
    const age = await stat(path).then(
      ({ mtimeMs }) => Date.now() - mtimeMs,
      () => 0,
    );
    if (age > day) await rm(path, { force: true });
  }
}

/**
 * Removes what was made for a pass whose answer was never kept. `holds` are the files the app
 * points to, so one it did apply stays, also when it never got to say so.
 */
export async function removeUnkept(
  files: Pick<Files, 'remove'>,
  made: readonly string[],
  holds: ReadonlySet<string>,
): Promise<void> {
  for (const id of made) if (!holds.has(id)) await files.remove(id).catch(() => {});
}

export function documentStore(
  files: DocumentFiles,
  documents: readonly SyncedDocument[],
  /** Told of every new file at once, so that it is remembered even if the app stops here. */
  making: (file: string) => void,
) {
  const current = new Map(documents.map((document) => [document.id, document]));
  const changes: DocumentChange[] = [];
  /** A file never changes under its id, so it is read through once. */
  const hashes = new Map<string, string>();

  async function hashOf(id: string, path: string): Promise<string> {
    let hash = hashes.get(id);
    if (hash === undefined) {
      const digest = createHash('sha256');
      for await (const chunk of createReadStream(path)) digest.update(chunk as Buffer);
      hashes.set(id, (hash = digest.digest('hex')));
    }
    return hash;
  }
  async function adopt(name: string, path: string): Promise<MessageFile> {
    const file = await files.adopt(name, path);
    making(file.id);
    return file;
  }
  function put(id: string, title: string, file: MessageFile): void {
    const stays = current.get(id)?.stays;
    current.set(id, { id, title, file, ...(stays ? { stays } : {}) });
    changes.push({ kind: 'write', id, title, file });
  }

  const store: DocumentStore = {
    async list() {
      return Promise.all(
        [...current.values()].map(async ({ id, title, file, stays }) => {
          const held = { id, title, ...(stays ? { stays } : {}) };
          try {
            const { name, path } = await files.locate(file.id);
            const { size } = await stat(path);
            return { ...held, name, size, hash: await hashOf(file.id, path) };
          } catch {
            // A file that is missing is not a document that was deleted.
            return { ...held, name: file.name, size: 0, hash: '', unreadable: true };
          }
        }),
      );
    },
    async read(id, offset, length) {
      const handle = await open((await files.locate(current.get(id)!.file.id)).path);
      try {
        const buffer = new Uint8Array(length);
        const { bytesRead } = await handle.read(buffer, 0, length, offset);
        return buffer.subarray(0, bytesRead);
      } finally {
        await handle.close();
      }
    },
    async part(key) {
      const path = await files.scratch(key);
      return {
        size: () =>
          stat(path).then(
            ({ size }) => size,
            () => 0,
          ),
        async truncate(size) {
          if (size) await truncate(path, size);
          else await writeFile(path, '', { mode: 0o600 });
        },
        append: (bytes) => appendFile(path, bytes),
      };
    },
    async write({ id, title, name }, key) {
      put(id, title, await adopt(name, await files.scratch(key)));
    },
    async copy(from, { id, title }) {
      if (current.has(id)) return;
      put(id, title, current.get(from)!.file as MessageFile);
    },
    async rename(id, title, name) {
      const held = current.get(id)!;
      const found = await files.locate(held.file.id);
      if (found.name !== name) {
        const path = await files.scratch('rename.' + held.file.id);
        await writeFile(path, createReadStream(found.path), { mode: 0o600 });
        return put(id, title, await adopt(name, path));
      }
      current.set(id, { ...held, title });
      changes.push({ kind: 'rename', id, title });
    },
    async remove(id) {
      current.delete(id);
      const keepUntil = new Date(Date.now() + recentlyDeletedDays * day).toISOString();
      changes.push({ kind: 'remove', id, keepUntil });
    },
  };
  return { store, changes };
}

/** A signed address is followed only to the storage of Maxelle. */
function storageAddress(url: string): string {
  if (!url.startsWith(cloud.storage + '/'))
    throw new ApiError(502, 'The address of the storage was not safe to open.');
  return url;
}

export function documentTransport(
  post: DocumentTransport['post'],
  request: typeof fetch,
): DocumentTransport {
  const failed = (status: number) =>
    // A refused address is asked for again, so it must not read like a refusal of the account.
    Object.assign(new Error('The storage did not take the document.'), {
      status: status >= 500 ? status : 502,
    });
  return {
    post,
    async put(url, body, size) {
      const response = await request(storageAddress(url), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(size) },
        body,
        duplex: 'half',
        redirect: 'error',
        signal: AbortSignal.timeout(moveMs),
      } as RequestInit);
      await response.body?.cancel();
      if (!response.ok) throw failed(response.status);
    },
    async get(url, from) {
      const response = await request(storageAddress(url), {
        ...(from ? { headers: { Range: `bytes=${from}-` } } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(moveMs),
      });
      if (!response.ok || !response.body) throw failed(response.status);
      return {
        from: response.status === 206 ? from : 0,
        body: response.body as unknown as AsyncIterable<Uint8Array>,
      };
    },
  };
}

/**
 * Documents of this computer for the sync engine. Nothing is changed in the workspace here: what
 * arrived is written to new files and listed, for the app to apply and then keep.
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  appendFile,
  open,
  readdir,
  readFile,
  rm,
  stat,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { deletedUntil, type DocumentChange, type SyncedDocument } from '../core/documents.js';
import type { MessageFile } from '../core/files.js';
import { isObject } from '../integrations/contracts.js';
import { ApiError } from '../integrations/errors.js';
import { bundleHead, bundleMagic, isBundle, readBundle } from '../sync/bundle.js';
import { documentBytes } from '../sync/chunks.js';
import { cloud } from '../sync/cloud.js';
import type { DocumentStore, DocumentTransport } from '../sync/documents.js';
import type { Files } from './files.js';

export type DocumentFiles = Pick<Files, 'locate' | 'scratch' | 'adopt'>;

const day = 24 * 60 * 60_000;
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
    const given = isObject(entry) ? entry : {};
    const { id, title, file, stays, images, access, anonymised, source } = given;
    const { at, by, roomId } = given;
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
      ...(images === undefined ? {} : { images: namedIds(images, 200) }),
      ...(access === undefined
        ? {}
        : { access: access === 'all' ? ('all' as const) : namedIds(access, 100) }),
      ...(anonymised === true ? { anonymised } : {}),
      ...(typeof source === 'string' && isId(source) ? { source } : {}),
      ...(typeof at === 'string' && !Number.isNaN(Date.parse(at)) ? { at: at.slice(0, 40) } : {}),
      ...(typeof by === 'string' && isId(by) ? { by } : {}),
      ...(typeof roomId === 'string' && isId(roomId) ? { roomId } : {}),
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
  /** Where the content of each listed document is. */
  const contents = new Map<string, string>();
  const bundles = new Set<string>();

  async function hashOf(path: string): Promise<string> {
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(path)) digest.update(chunk as Buffer);
    return digest.digest('hex');
  }
  /** The bytes that travel for a document, as they are on the disk. */
  async function content(document: SyncedDocument) {
    const { id, file, images = [], access, anonymised, source } = document;
    const main = await files.locate(file.id);
    const { size } = await stat(main.path);
    if (!images.length && !access && !anonymised && !source) {
      let hash = hashes.get(file.id);
      if (hash === undefined) hashes.set(file.id, (hash = await hashOf(main.path)));
      return { name: main.name, path: main.path, size, hash };
    }
    const pictures = await Promise.all(
      images.map(async (picture) => {
        const found = await files.locate(picture);
        return { ...found, id: picture, size: (await stat(found.path)).size };
      }),
    );
    const path = await files.scratch('bundle.' + id);
    bundles.add(path);
    await writeFile(
      path,
      bundleHead({
        ...(access ? { access } : {}),
        ...(anonymised ? { anonymised } : {}),
        ...(source ? { source } : {}),
        main: size,
        images: pictures.map(({ id, name, size }) => ({ id, name, size })),
      }),
      { mode: 0o600 },
    );
    for (const part of [main, ...pictures])
      for await (const chunk of createReadStream(part.path))
        await appendFile(path, chunk as Buffer);
    return { name: main.name, path, size: (await stat(path)).size, hash: await hashOf(path) };
  }
  async function adopt(name: string, path: string): Promise<MessageFile> {
    const file = await files.adopt(name, path);
    making(file.id);
    return file;
  }
  /** Makes the files of what arrived: the document, and the pictures not here yet. */
  async function unpack(name: string, key: string) {
    const path = await files.scratch(key);
    const handle = await open(path);
    const start = new Uint8Array(bundleMagic.length);
    await handle.read(start, 0, start.length, 0).finally(() => handle.close());
    if (!isBundle(start)) return { file: await adopt(name, path) };
    if ((await stat(path)).size > documentBytes) throw invalid();
    const { main, images, ...about } = readBundle(await readFile(path))!;
    for (const picture of images) {
      if (
        await files.locate(picture.id).then(
          () => true,
          () => false,
        )
      )
        continue;
      const arriving = await files.scratch('picture.' + picture.id);
      await writeFile(arriving, picture.data, { mode: 0o600 });
      making((await files.adopt(picture.name, arriving, picture.id)).id);
    }
    const arriving = await files.scratch('main.' + key);
    await writeFile(arriving, main, { mode: 0o600 });
    const file = await adopt(name, arriving);
    await rm(path, { force: true });
    return { file, ...about, ...(images.length ? { images: images.map(({ id }) => id) } : {}) };
  }
  function put(id: string, title: string, held: Omit<SyncedDocument, 'id' | 'title'>): void {
    const stays = current.get(id)?.stays;
    const { file, images, access, anonymised, source } = held;
    const extras = {
      ...(images ? { images } : {}),
      ...(access ? { access } : {}),
      ...(anonymised ? { anonymised } : {}),
      ...(source ? { source } : {}),
    };
    current.set(id, { id, title, file, ...extras, ...(stays ? { stays } : {}) });
    changes.push({ kind: 'write', id, title, file: file as MessageFile, ...extras });
  }

  const store: DocumentStore = {
    async list() {
      const listed = [];
      // One at a time, so a long list does not hold many bundles at once.
      for (const document of current.values()) {
        const { id, title, file, stays, at, by, roomId } = document;
        const held = {
          id,
          title,
          ...(stays ? { stays } : {}),
          ...(at ? { at, by: by ?? '' } : {}),
          ...(roomId ? { roomId } : {}),
        };
        try {
          const { name, path, size, hash } = await content(document);
          contents.set(id, path);
          listed.push({ ...held, name, size, hash });
        } catch {
          // A file that is missing is not a document that was deleted.
          listed.push({ ...held, name: file.name, size: 0, hash: '', unreadable: true });
        }
      }
      return listed;
    },
    async read(id, offset, length) {
      const handle = await open(contents.get(id) ?? (await content(current.get(id)!)).path);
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
      put(id, title, await unpack(name, key));
      contents.delete(id);
    },
    async copy(from, { id, title }) {
      if (current.has(id)) return;
      put(id, title, current.get(from)!);
      const path = contents.get(from);
      if (path) contents.set(id, path);
    },
    async rename(id, title, name) {
      const held = current.get(id)!;
      const found = await files.locate(held.file.id);
      if (found.name !== name) {
        const path = await files.scratch('rename.' + held.file.id);
        await writeFile(path, createReadStream(found.path), { mode: 0o600 });
        contents.delete(id);
        return put(id, title, { ...held, file: await adopt(name, path) });
      }
      current.set(id, { ...held, title });
      changes.push({ kind: 'rename', id, title });
    },
    async remove(id) {
      current.delete(id);
      changes.push({ kind: 'remove', id, keepUntil: deletedUntil() });
    },
  };
  /** The bundles are copies made for this pass only. */
  const clean = async () => {
    for (const path of bundles) await rm(path, { force: true });
  };
  return { store, changes, clean };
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

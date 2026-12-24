import { fileKind, fileName, type Message, type MessageFile } from '@maxelle/core';
import type { Part } from './provider.js';

export const attachmentLimits = { count: 5, bytes: 5 * 1024 * 1024 } as const;
/** Earlier files go along again with each message, newest first, up to this much. */
const requestBytes = 20 * 1024 * 1024;

/** A file chosen for a message that is not sent yet. */
export interface Picked {
  uri: string;
  name: string;
  size: number;
}

/** Where the bytes live: in the private storage of the app, never in the workspace. */
export interface FileStore {
  id(): string;
  keep(file: MessageFile, uri: string): Promise<void>;
  base64(file: MessageFile): Promise<string | null>;
  text(file: MessageFile): Promise<string | null>;
  uri(file: MessageFile): string | null;
  /** The file kept under an id, for one known by its id alone. */
  find(id: string): MessageFile | null;
  /** Keeps bytes that arrived as base64. */
  write(file: MessageFile, data: string): Promise<void>;
  /** Hands the file to another app. */
  share(file: MessageFile): Promise<void>;
  remove(ids: readonly string[]): void;
}

const images: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
};
const texts = ['txt', 'md', 'csv'];

export const isImage = (name: string) => Object.hasOwn(images, fileKind(name) ?? '');

export function addPicked(
  have: readonly Picked[],
  found: readonly Picked[],
): { files: Picked[]; problem: string } {
  const files = [...have];
  let problem = '';
  for (const entry of found) {
    const name = fileName(entry.name) || 'File';
    const kind = fileKind(name) ?? '';
    if (kind !== 'pdf' && !texts.includes(kind) && !isImage(name))
      problem = `${name} cannot be sent. Add a JPEG, PNG, WebP or GIF image, a PDF or a plain text file.`;
    else if (entry.size > attachmentLimits.bytes) problem = `${name} is larger than 5 MB.`;
    else if (files.length >= attachmentLimits.count)
      problem = `A message can hold ${attachmentLimits.count} files.`;
    else files.push({ ...entry, name });
  }
  return { files, problem };
}

async function part(store: FileStore, file: MessageFile): Promise<Part | null> {
  const kind = fileKind(file.name) ?? '';
  if (texts.includes(kind)) {
    const text = await store.text(file);
    return text === null ? null : { type: 'text', text: `File ${file.name}:\n${text}` };
  }
  if (kind !== 'pdf' && !isImage(file.name)) return null;
  const data = await store.base64(file);
  if (data === null) return null;
  return kind === 'pdf'
    ? { type: 'pdf', name: file.name, data }
    : { type: 'image', mediaType: images[kind]!, data };
}

export async function loadParts(
  messages: readonly Message[],
  store: FileStore,
): Promise<Map<string, Part>> {
  const loaded = new Map<string, Part>();
  let room = requestBytes;
  for (const message of [...messages].reverse()) {
    if (message.role !== 'user') continue;
    for (const file of message.files ?? []) {
      if (file.size > room) continue;
      const found = await part(store, file);
      if (!found) continue;
      loaded.set(file.id, found);
      room -= file.size;
    }
  }
  return loaded;
}

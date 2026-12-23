import { decodeFile, fileKind, type MessageFile } from './files.js';
import { meetingOfRoom } from './meetings.js';
import type { Room, Workspace } from './types.js';

export interface DocumentVersion {
  file: MessageFile;
  at: string;
  /** The agent that made it. Empty for the person. */
  by: string;
}
/** A document people and agents write together. The newest version comes last. */
export interface WorkDocument {
  id: string;
  title: string;
  /** The conversation that belongs to it. */
  roomId: string;
  createdAt: string;
  versions: DocumentVersion[];
  /** Who may read it outside its conversation: everyone or these agents. Missing means nobody. */
  access?: 'all' | string[];
  /** Personal data is replaced in it. The table of real values never is part of the workspace. */
  anonymised?: true;
  /** Files of the pictures in it, kept on this computer and removed with it. */
  images?: string[];
  /** Files of the last export. */
  exports?: string[];
}

export const documentLimits = { documents: 200, versions: 20, title: 120, images: 200 } as const;
/** Saves of the person this close together are one version. Each change of an agent is its own. */
const sameSitting = 10 * 60_000;

export const newestVersion = (document: WorkDocument): DocumentVersion => document.versions.at(-1)!;

const titleOf = (value: string) =>
  value.replace(/\s+/g, ' ').trim().slice(0, documentLimits.title) || 'Untitled document';

export function addDocument(
  state: Workspace,
  input: {
    id: string;
    title: string;
    roomId: string;
    file: MessageFile;
    by?: string;
    images?: readonly string[];
  },
  now = new Date(),
): Workspace {
  const documents = state.documents ?? [];
  if (documents.length >= documentLimits.documents)
    throw new Error(`Maxelle keeps up to ${documentLimits.documents} documents. Delete one first.`);
  if (documents.some(({ id }) => id === input.id)) throw new Error('This document already exists.');
  const at = now.toISOString();
  return {
    ...state,
    documents: [
      ...documents,
      {
        id: input.id,
        title: titleOf(input.title),
        roomId: input.roomId,
        createdAt: at,
        versions: [{ file: input.file, at, by: input.by ?? '' }],
        ...(input.images?.length ? { images: [...input.images] } : {}),
      },
    ],
  };
}

const change = (
  state: Workspace,
  id: string,
  update: (document: WorkDocument) => WorkDocument,
): Workspace => ({
  ...state,
  documents: (state.documents ?? []).map((item) => (item.id === id ? update(item) : item)),
});

/** Keeps the first version always, so a document can go back to how it came. */
export function saveVersion(
  state: Workspace,
  id: string,
  file: MessageFile,
  by = '',
  now = new Date(),
  /** Going back to an older version must not swallow the newest one. */
  apart = false,
): Workspace {
  return change(state, id, (document) => {
    const last = newestVersion(document);
    const together =
      !apart &&
      !by &&
      !last.by &&
      document.versions.length > 1 &&
      now.getTime() - Date.parse(last.at) < sameSitting;
    const [first, ...rest] = together ? document.versions.slice(0, -1) : document.versions;
    return {
      ...document,
      versions: [
        first!,
        ...rest.slice(-(documentLimits.versions - 2)),
        // The time of the first save stays, so a long sitting still becomes several versions.
        { file, at: together ? last.at : now.toISOString(), by },
      ],
    };
  });
}

export const renameDocument = (state: Workspace, id: string, title: string): Workspace =>
  change(state, id, (document) => ({ ...document, title: titleOf(title) }));

export const setDocumentAccess = (
  state: Workspace,
  id: string,
  access: WorkDocument['access'],
): Workspace =>
  change(state, id, ({ access: _, ...document }) => ({
    ...document,
    ...(access ? { access } : {}),
  }));

export const markAnonymised = (state: Workspace, id: string): Workspace =>
  change(state, id, (document) => ({ ...document, anonymised: true }));

export function addImage(state: Workspace, id: string, fileId: string): Workspace {
  return change(state, id, (document) => {
    const images = document.images ?? [];
    if (images.length >= documentLimits.images)
      throw new Error(`A document keeps up to ${documentLimits.images} pictures.`);
    return { ...document, images: [...images, fileId] };
  });
}

export const setExports = (state: Workspace, id: string, exports: string[]): Workspace =>
  change(state, id, (document) => ({ ...document, exports }));

export const linkDocument = (state: Workspace, id: string, roomId: string): Workspace =>
  change(state, id, (document) => ({ ...document, roomId }));

export const deleteDocument = (state: Workspace, id: string): Workspace => ({
  ...state,
  documents: (state.documents ?? []).filter((document) => document.id !== id),
});

/** The document a file in a conversation became. */
export const documentOfFile = (state: Workspace, fileId: string): WorkDocument | undefined =>
  state.documents?.find(({ versions }) => versions.some(({ file }) => file.id === fileId));

export const documentOfImage = (state: Workspace, fileId: string): WorkDocument | undefined =>
  state.documents?.find(({ images }) => images?.includes(fileId));

/** The document a conversation is about: the one changed last. */
export const documentOfRoom = (state: Workspace, roomId: string): WorkDocument | undefined =>
  state.documents
    ?.filter((document) => document.roomId === roomId)
    .reduce<
      WorkDocument | undefined
    >((last, next) => (last && newestVersion(last).at > newestVersion(next).at ? last : next), undefined);

/**
 * A conversation that belongs to a document and is reached through it. One where the file of the
 * document was written or opened stays an ordinary conversation, and so does a meeting.
 */
export function ofDocument(state: Workspace, roomId: string): boolean {
  const own = state.documents?.filter((document) => document.roomId === roomId) ?? [];
  if (!own.length || meetingOfRoom(state, roomId)) return false;
  const messages = state.rooms.find((room) => room.id === roomId)?.messages ?? [];
  const attached = new Set(messages.flatMap(({ files = [] }) => files.map((file) => file.id)));
  return own.some((document) => !attached.has(document.versions[0]!.file.id));
}

/** The conversations that lists of conversations show. */
export const listedRooms = (state: Workspace): Room[] =>
  state.documents?.length ? state.rooms.filter((room) => !ofDocument(state, room.id)) : state.rooms;

/** What an agent can write that opens in an editor. Tables stay files until somebody opens them. */
const written: readonly (string | undefined)[] = ['docx', 'md', 'html', 'maxslides', 'maxcanvas'];

/** Such files an agent wrote in a conversation become documents, or versions of the ones there. */
export function keepWritten(
  state: Workspace,
  roomId: string,
  files: readonly MessageFile[],
  by: string,
  ids: () => string,
  now = new Date(),
): Workspace {
  return files.reduce((next, file) => {
    // A change made in the editor is a version already.
    if (!written.includes(fileKind(file.name)) || documentOfFile(next, file.id)) return next;
    const known = file.change && documentOfFile(next, file.change.from);
    if (known) return saveVersion(next, known.id, file, by, now);
    const title = file.name.replace(/\.[^.]+$/, '');
    return addDocument(next, { id: ids(), title, roomId, file, by }, now);
  }, state);
}

/** A document that cannot be read is left out, and its files stay on the disk. */
export function decodeDocuments(value: unknown): WorkDocument[] {
  if (!Array.isArray(value)) return [];
  const text = (entry: unknown, most: number): entry is string =>
    typeof entry === 'string' && entry.length <= most;
  const isTime = (entry: unknown): entry is string =>
    text(entry, 40) && !Number.isNaN(Date.parse(entry));
  const isId = (entry: unknown): entry is string =>
    typeof entry === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(entry);
  const seen = new Set<string>();
  return value.flatMap((entry: unknown): WorkDocument[] => {
    if (typeof entry !== 'object' || entry === null) return [];
    const { id, title, roomId, createdAt, versions, access, anonymised, images, exports } =
      entry as Record<string, unknown>;
    const files = (value: unknown) =>
      Array.isArray(value) ? [...new Set(value.filter(isId))].slice(0, documentLimits.images) : [];
    if (!isId(id) || seen.has(id) || !text(title, documentLimits.title) || !isTime(createdAt))
      return [];
    const kept = (Array.isArray(versions) ? versions : []).flatMap(
      (version: unknown): DocumentVersion[] => {
        const { file, at, by } = (version ?? {}) as Record<string, unknown>;
        const known = decodeFile(file);
        return known && isTime(at) ? [{ file: known, at, by: isId(by) ? by : '' }] : [];
      },
    );
    if (!kept.length) return [];
    seen.add(id);
    // Anything unclear means nobody.
    const readers =
      access === 'all'
        ? access
        : Array.isArray(access)
          ? [...new Set(access.filter(isId))].slice(0, 100)
          : undefined;
    return [
      {
        id,
        title,
        roomId: isId(roomId) ? roomId : '',
        createdAt,
        versions: kept,
        ...(readers ? { access: readers } : {}),
        ...(anonymised === true ? { anonymised } : {}),
        ...(files(images).length ? { images: files(images) } : {}),
        ...(files(exports).length ? { exports: files(exports) } : {}),
      },
    ];
  });
}

import { decodeFile, fileKind, type MessageFile } from './files.js';
import { meetingOfRoom } from './meetings.js';
import { projectOfRoom } from './projects.js';
import { deleteRoom } from './threads.js';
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
  /** The document this anonymised copy was made from. Empty when that one is on another device. */
  source?: string;
  /** Why it never leaves this computer, or `shared` when the person said an unsure one may. */
  stays?: 'chosen' | 'original' | 'real' | 'shared';
}
export interface DeletedDocument {
  document: WorkDocument;
  /** When it goes for good, with its files. */
  until: string;
}
/** What the person did to documents that the next sync has to be told. */
export interface DocumentActs {
  deleted: string[];
  edited: string[];
}

export const documentLimits = { documents: 200, versions: 20, title: 120, images: 200 } as const;
export const recentlyDeletedDays = 30;
const actsKept = 1000;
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
  return change(named(state, { edited: id }), id, (document) => {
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

/** What the sync needs to know about a document of this computer. */
export interface SyncedDocument {
  id: string;
  title: string;
  /** The newest version. */
  file: { id: string; name: string };
  stays?: boolean;
  images?: string[];
  access?: 'all' | string[];
  anonymised?: true;
  source?: string;
  /** When the newest version was made, by whom, and in which conversation the document lives. */
  at?: string;
  by?: string;
  roomId?: string;
}
export type DocumentChange =
  | {
      kind: 'write';
      id: string;
      title: string;
      file: MessageFile;
      images?: string[];
      access?: 'all' | string[];
      anonymised?: true;
      source?: string;
    }
  | { kind: 'rename'; id: string; title: string }
  /** Deleted on another device. */
  | { kind: 'remove'; id: string; keepUntil: string };

function synced(state: Workspace, document: WorkDocument): SyncedDocument {
  const { id, title, images, access, anonymised, source, roomId } = document;
  const { file, at, by } = newestVersion(document);
  const { id: fileId, name } = file;
  return {
    at,
    by,
    ...(roomId ? { roomId } : {}),
    id,
    title,
    file: { id: fileId, name },
    ...(staysBecause(state, document) ? { stays: true } : {}),
    ...(images?.length ? { images: [...images].sort() } : {}),
    ...(access ? { access: access === 'all' ? access : [...access].sort() } : {}),
    ...(anonymised ? { anonymised } : {}),
    ...(source ? { source } : {}),
  };
}
export const documentsToSync = (state: Workspace): SyncedDocument[] =>
  (state.documents ?? []).map((document) => synced(state, document));

/** Changes when anything that travels with the document does. */
export const documentMark = ({
  stays: _,
  at: __,
  by: ___,
  roomId: ____,
  ...document
}: SyncedDocument): string => JSON.stringify(document);

/** Nothing that arrived may replace what was changed here since the pass read it. */
export function canApplyChanges(
  state: Workspace,
  changes: readonly DocumentChange[],
  sent: readonly SyncedDocument[],
): boolean {
  const before = new Map(sent.map((document) => [document.id, documentMark(document)]));
  const now = new Map(
    documentsToSync(state).map((document) => [document.id, documentMark(document)]),
  );
  return changes.every(({ id }) => before.get(id) === now.get(id));
}

export function applyDocumentChanges(
  state: Workspace,
  changes: readonly DocumentChange[],
  now = new Date(),
): Workspace {
  return changes.reduce((next, entry) => {
    const { id } = entry;
    if (entry.kind === 'remove')
      return trashDocument(next, id, { until: entry.keepUntil, mine: false });
    if (entry.kind === 'rename') return renameDocument(next, id, entry.title);
    const waiting = next.deletedDocuments?.find((found) => found.document.id === id);
    const known = next.documents?.find((found) => found.id === id) ?? waiting?.document;
    const version = { file: entry.file, at: now.toISOString(), by: '' };
    const versions = !known
      ? [version]
      : newestVersion(known).file.id === entry.file.id
        ? known.versions
        : [
            known.versions[0]!,
            ...known.versions.slice(1).slice(-(documentLimits.versions - 2)),
            version,
          ];
    const images = [...new Set([...(known?.images ?? []), ...(entry.images ?? [])])];
    // The original of an arriving anonymised copy is on another device when nothing says which.
    const source = entry.source ?? known?.source ?? (entry.anonymised && !known ? '' : undefined);
    const held: WorkDocument = {
      ...(known ?? {
        id,
        title: '',
        roomId: '',
        createdAt: now.toISOString(),
        versions,
      }),
    };
    delete held.access;
    const document: WorkDocument = {
      ...held,
      title: titleOf(entry.title),
      versions,
      ...(entry.access ? { access: entry.access } : {}),
      ...(entry.anonymised ? { anonymised: true } : {}),
      ...(source === undefined ? {} : { source }),
      ...(images.length ? { images } : {}),
    };
    const documents = next.documents ?? [];
    return {
      ...(waiting ? untrashed(next, id) : next),
      documents: documents.some((found) => found.id === id)
        ? documents.map((found) => (found.id === id ? document : found))
        : [...documents, document],
    };
  }, state);
}

/** Drops the acts a pass took care of, unless the document changed again meanwhile. */
export function forgetActs(
  state: Workspace,
  done: { deleted: readonly string[]; edited: readonly string[] },
  sent: readonly SyncedDocument[],
): Workspace {
  const { deleted = [], edited = [] } = state.documentSync ?? {};
  const before = new Map(sent.map((document) => [document.id, documentMark(document)]));
  const now = new Map(
    documentsToSync(state).map((document) => [document.id, documentMark(document)]),
  );
  const next = {
    deleted: deleted.filter((id) => !done.deleted.includes(id) || now.has(id)),
    edited: edited.filter((id) => !done.edited.includes(id) || before.get(id) !== now.get(id)),
  };
  return next.deleted.length === deleted.length && next.edited.length === edited.length
    ? state
    : { ...state, documentSync: next };
}

export const renameDocument = (state: Workspace, id: string, title: string): Workspace =>
  change(state, id, (document) => ({ ...document, title: titleOf(title) }));

export const setDocumentAccess = (
  state: Workspace,
  id: string,
  access: WorkDocument['access'],
): Workspace =>
  change(named(state, { edited: id }), id, ({ access: _, ...document }) => ({
    ...document,
    ...(access ? { access } : {}),
  }));

export const markAnonymised = (state: Workspace, id: string, source?: string): Workspace =>
  change(named(state, { edited: id }), id, (document) => ({
    ...document,
    anonymised: true,
    ...(source === undefined ? {} : { source }),
  }));

export const setStays = (state: Workspace, id: string, stays: WorkDocument['stays']): Workspace =>
  change(state, id, ({ stays: _, ...document }) => ({
    ...document,
    ...(stays ? { stays } : {}),
  }));

const copyTitle = (title: string) => title.replace(/ \((hidden|real data)\)/g, '');

/**
 * Why a document stays on this computer. `unsure` is for one that may be the original of a copy
 * made before the app remembered which document that was.
 */
export function staysBecause(
  state: Workspace,
  document: WorkDocument,
): 'chosen' | 'original' | 'real' | 'unsure' | undefined {
  const all = [
    ...(state.documents ?? []),
    ...(state.deletedDocuments ?? []).map((entry) => entry.document),
  ];
  if (document.stays === 'real' || document.title.includes('(real data)')) return 'real';
  // A copy of a copy does not hold the earlier copy back: only what has the real values stays.
  const hidden = all.some(({ source }) => source === document.id) && !document.anonymised;
  if (document.stays === 'original' || hidden) return 'original';
  if (document.stays) return document.stays === 'shared' ? undefined : document.stays;
  if (document.anonymised) return undefined;
  const unlinked = all.filter((copy) => copy.anonymised && copy.source === undefined);
  const guessed = unlinked.some((copy) => {
    const older = all.filter((other) => !other.anonymised && other.createdAt <= copy.createdAt);
    const titled = older.filter((other) => other.title === copyTitle(copy.title));
    // The title was replaced or renamed, so any older one could be the original.
    return (titled.length ? titled : older).includes(document);
  });
  return guessed ? 'unsure' : undefined;
}

export function addImage(state: Workspace, id: string, fileId: string): Workspace {
  return change(named(state, { edited: id }), id, (document) => {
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

function named(state: Workspace, act: { deleted?: string; edited?: string }): Workspace {
  const { deleted = [], edited = [] } = state.documentSync ?? {};
  const id = act.deleted ?? act.edited!;
  const without = (list: string[]) => list.filter((entry) => entry !== id);
  return {
    ...state,
    documentSync: {
      deleted: act.deleted ? [...without(deleted), id].slice(-actsKept) : without(deleted),
      edited: act.edited ? [...without(edited), id].slice(-actsKept) : without(edited),
    },
  };
}

export const deletedUntil = (now = new Date()): string =>
  new Date(now.getTime() + recentlyDeletedDays * 24 * 60 * 60_000).toISOString();

/** Moves a document to Recently deleted. `mine` is false for a deletion made on another device. */
export function trashDocument(
  state: Workspace,
  id: string,
  { until = deletedUntil(), mine = true }: { until?: string; mine?: boolean } = {},
): Workspace {
  const document = state.documents?.find((entry) => entry.id === id);
  if (!document) return state;
  const next = {
    ...deleteDocument(state, id),
    deletedDocuments: [
      ...(state.deletedDocuments ?? []).filter((entry) => entry.document.id !== id),
      { document, until },
    ],
  };
  return mine ? named(next, { deleted: id }) : next;
}

const untrashed = (state: Workspace, id: string): Workspace => ({
  ...state,
  deletedDocuments: (state.deletedDocuments ?? []).filter((entry) => entry.document.id !== id),
});

/** The person brings it back, which the sync is told, so it is not taken for an old copy. */
export function restoreDocument(state: Workspace, id: string): Workspace {
  const found = state.deletedDocuments?.find((entry) => entry.document.id === id);
  if (!found) return state;
  const documents = state.documents ?? [];
  if (documents.length >= documentLimits.documents)
    throw new Error(`Maxelle keeps up to ${documentLimits.documents} documents. Delete one first.`);
  return named(untrashed({ ...state, documents: [...documents, found.document] }, id), {
    edited: id,
  });
}

/** Drops what has waited long enough, or one the person removes for good. */
export function purgeDocuments(
  state: Workspace,
  { id, now = new Date() }: { id?: string | undefined; now?: Date } = {},
): { state: Workspace; purged: WorkDocument[] } {
  const gone = (state.deletedDocuments ?? []).filter((entry) =>
    id === undefined ? Date.parse(entry.until) <= now.getTime() : entry.document.id === id,
  );
  let next = state;
  for (const { document } of gone) {
    const { roomId } = document;
    // An empty conversation nobody ever saw goes with its document.
    const room = next.rooms.find((entry) => entry.id === roomId);
    const unused = !!room && !room.messages.length && ofDocument(next, roomId);
    next = untrashed(next, document.id);
    const still = [
      ...(next.documents ?? []),
      ...(next.deletedDocuments ?? []).map((entry) => entry.document),
    ].some((other) => other.roomId === roomId);
    if (unused && !still) next = deleteRoom(next, roomId);
  }
  return { state: next, purged: gone.map((entry) => entry.document) };
}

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
  const own = [
    ...(state.documents ?? []),
    ...(state.deletedDocuments ?? []).map((entry) => entry.document),
  ].filter((document) => document.roomId === roomId);
  if (!own.length || meetingOfRoom(state, roomId)) return false;
  const messages = state.rooms.find((room) => room.id === roomId)?.messages ?? [];
  const attached = new Set(messages.flatMap(({ files = [] }) => files.map((file) => file.id)));
  return own.some((document) => !attached.has(document.versions[0]!.file.id));
}

/** The conversations that lists of conversations show. */
export const listedRooms = (state: Workspace): Room[] =>
  state.documents?.length || state.deletedDocuments?.length || state.projects?.length
    ? state.rooms.filter((room) => !ofDocument(state, room.id) && !projectOfRoom(state, room.id))
    : state.rooms;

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
    const { source, stays } = entry as Record<string, unknown>;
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
        ...(source === '' || isId(source) ? { source } : {}),
        // Anything unclear stays here.
        ...(stays === undefined
          ? {}
          : {
              stays:
                stays === 'original' || stays === 'real' || stays === 'shared' ? stays : 'chosen',
            }),
        ...(files(images).length ? { images: files(images) } : {}),
        ...(files(exports).length ? { exports: files(exports) } : {}),
      },
    ];
  });
}

export function decodeDeletedDocuments(value: unknown): DeletedDocument[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry: unknown): DeletedDocument[] => {
    const { document, until } = (entry ?? {}) as Record<string, unknown>;
    const [known] = decodeDocuments([document]);
    if (!known) return [];
    // A date that cannot be read starts the 30 days again, so nothing goes early.
    const readable = typeof until === 'string' && !Number.isNaN(Date.parse(until));
    return [{ document: known, until: readable ? until : deletedUntil() }];
  });
}

export function decodeDocumentActs(value: unknown): DocumentActs {
  const { deleted, edited } = (value ?? {}) as Record<string, unknown>;
  const ids = (list: unknown) =>
    Array.isArray(list)
      ? list
          .filter(
            (id): id is string => typeof id === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(id),
          )
          .slice(-actsKept)
      : [];
  return { deleted: ids(deleted), edited: ids(edited) };
}

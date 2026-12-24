/**
 * Keeps the documents of a person the same on their devices. The service holds one sealed version
 * of each. A version names its parents inside the seal, so the service can neither swap one for
 * another nor bring an old one back to a device that saw a newer one.
 * Web Crypto only, like the rest here.
 */
import { chunkBytes, chunkExtra, chunksOf, documentBytes, sealedSize } from './chunks.js';
import type { Keys } from './seal.js';

type Bytes = Uint8Array<ArrayBuffer>;

export interface LocalDocument {
  id: string;
  title: string;
  /** The file name, which says what kind of document it is. */
  name: string;
  size: number;
  /** SHA-256 of the content, in hex. */
  hash: string;
  /** Never leaves this device, like the original of an anonymised copy. */
  stays?: boolean;
  /** When this content was made, by whom (empty for the person), and where it is talked about. */
  at?: string;
  by?: string;
  roomId?: string;
  /** Listed but not readable now, so nothing is concluded from it. */
  unreadable?: boolean;
}
/** A download on its way, kept between tries. */
export interface Part {
  size(): Promise<number>;
  truncate(size: number): Promise<void>;
  append(bytes: Bytes): Promise<void>;
}
export interface DocumentStore {
  /** Every document of this device. One that is missing is left alone, never taken as deleted. */
  list(): Promise<LocalDocument[]>;
  read(id: string, offset: number, length: number): Promise<Bytes>;
  part(key: string): Promise<Part>;
  /** Creates or replaces a document with what `key` collected. */
  write(document: Omit<LocalDocument, 'stays' | 'unreadable'>, key: string): Promise<void>;
  /** Keeps what `from` holds now under a second id. Nothing happens if `to` is there already. */
  copy(from: string, to: { id: string; title: string }): Promise<void>;
  rename(id: string, title: string, name: string): Promise<void>;
  remove(id: string): Promise<void>;
}
export interface DocumentTransport {
  post(body: object): Promise<unknown>;
  put(url: string, body: ReadableStream<Uint8Array>, size: number): Promise<void>;
  /** The object from byte `from` on, or from the start when that is what `from` says. */
  get(url: string, from: number): Promise<{ from: number; body: AsyncIterable<Uint8Array> }>;
}

/** What is sealed about one version. */
interface Meta {
  id: string;
  /** Counts the versions. */
  n: number;
  /** The versions before, the parent first. */
  history: string[];
  /** Marks of what the content was before, the last one first. */
  past: string[];
  title: string;
  name: string;
  size: number;
  hash: string;
  content: string;
  /** For devices that only read: when the content was made, by whom, and its conversation. */
  at?: string;
  by?: string;
  roomId?: string;
  /** `withdrawn` is no longer synced, and every device keeps what it has. */
  gone?: 'deleted' | 'withdrawn';
}
export type KnownDocument = Meta & {
  version: string;
  /** This device withdrew it, so it may share it again. */
  own?: true;
};
export interface DocumentState {
  cursor: number;
  /** What this device last agreed on with the service, by the id of the document. */
  known: Record<string, KnownDocument>;
  /** Content ids of uploads that did not finish, so a retry asks for the same one. */
  pending: Record<string, { hash: string; content: string }>;
}
export const freshDocuments = (): DocumentState => ({ cursor: 0, known: {}, pending: {} });

export type Problem = 'plan' | 'full' | 'busy' | 'large' | 'failed' | 'untrusted';
export interface DocumentResult {
  state: DocumentState;
  problems: { id: string; problem: Problem }[];
  /** Documents changed in two places. `copy` holds what this device had. */
  conflicts: { id: string; copy: string }[];
  /**
   * What went up without anything changing here. It is true even if the caller cannot apply the
   * rest, and remembering it keeps the next pass from seeing its own upload as a change elsewhere.
   */
  sent: Record<string, KnownDocument>;
  /** Deletions that need not be named again. */
  deleted: string[];
  /** Acts named in `edited` that need not be named again. */
  edited: string[];
  /** Synced before, and now neither listed nor named as deleted. Nothing was done with them. */
  missing: string[];
  /** Deletions held back until the person says yes: named here, or arrived from elsewhere. */
  confirm: { here: string[]; elsewhere: string[] };
  used: number;
  space: number;
  /** There is more to move than one pass takes. */
  more: boolean;
}

export const historyKept = 32;
const markOf = (hash: string) => hash.slice(0, 32);
/** Whether the content here is one the version has left behind. */
const older = (meta: { hash: string; past: string[] }, hash: string) =>
  hash !== meta.hash && meta.past.includes(markOf(hash));
/** Uploads and downloads of one pass. They run one at a time. */
export const transfersPerPass = 20;
const attempts = 3;
const rounds = 3;
/** More deletions than this in one pass, and more than a quarter of all, are asked about first. */
const deletionsUnasked = 5;
const sealedChunk = chunkBytes + chunkExtra;

const metaName = (document: string, version: string) => `document:${document}:${version}`;
const chunkName = (document: string, content: string, index: number, total: number) =>
  `blob:${document}:${content}:${index}/${total}`;
const randomId = () =>
  [...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');

class Untrusted extends Error {}
/** The service moved on while this pass ran. */
class Moved extends Error {}
const statusOf = (error: unknown) => (error as { status?: number }).status;
/** Signed out, a different code or an erased copy end the pass. */
const fatal = (error: unknown) => [401, 409, 410].includes(statusOf(error) ?? 0);

function metaOf(value: unknown): Meta {
  const meta = value as Meta;
  if (
    typeof meta?.id !== 'string' ||
    !/^[a-zA-Z0-9._-]{1,128}$/.test(meta.id) ||
    !Number.isSafeInteger(meta.n) ||
    !Array.isArray(meta.history) ||
    !Array.isArray(meta.past) ||
    typeof meta.title !== 'string' ||
    typeof meta.name !== 'string' ||
    !Number.isSafeInteger(meta.size) ||
    meta.size < 0 ||
    meta.size > documentBytes ||
    typeof meta.hash !== 'string' ||
    typeof meta.content !== 'string'
  )
    throw new Untrusted();
  return meta;
}

/** Seals one chunk at a time, as the upload takes them. */
function sealedStream(
  keys: Keys,
  store: DocumentStore,
  id: string,
  document: string,
  content: string,
  size: number,
): ReadableStream<Uint8Array> {
  const total = chunksOf(size);
  let index = 0;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const length = Math.min(chunkBytes, size - index * chunkBytes);
        const plain = await store.read(id, index * chunkBytes, length);
        if (plain.length !== length) throw new Error('The document changed while it was sent.');
        controller.enqueue(await keys.sealBytes(chunkName(document, content, index, total), plain));
        if (++index === total) controller.close();
      },
    },
    { highWaterMark: 0 },
  );
}

export async function syncDocuments(
  before: DocumentState,
  keys: Keys,
  store: DocumentStore,
  transport: DocumentTransport,
  {
    device,
    deleted = [],
    edited = [],
    fetch: fetchAgain = [],
    answers = {},
    now = () => new Date(),
    wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
  }: {
    device: string;
    /** Documents the person deleted on this device, until a result names them. */
    deleted?: readonly string[];
    /**
     * Documents whose content the person made or brought back in the app. Without that, content the
     * service already left behind is an old copy and never a new edit.
     */
    edited?: readonly string[];
    /** Missing documents to fetch again. */
    fetch?: readonly string[];
    /** To a `confirm` of an earlier pass. `keep` sends a document deleted elsewhere up again. */
    answers?: { remove?: readonly string[]; keep?: readonly string[] };
    now?: () => Date;
    wait?: (ms: number) => Promise<void>;
  },
): Promise<DocumentResult> {
  const state: DocumentState = {
    cursor: before.cursor,
    known: { ...before.known },
    pending: { ...before.pending },
  };
  const problems = new Map<string, Problem>();
  const conflicts: DocumentResult['conflicts'] = [];
  const committed = new Set<string>();
  const changedHere = new Set<string>();
  const approved = new Set(answers.remove);
  const kept = new Set(answers.keep);
  const confirmed = new Set<string>();
  const meant = new Set(edited);
  const wanted = new Set(fetchAgain);
  const acted = new Set<string>();
  const missing = new Set<string>();
  /** Deletions of this pass that nobody was asked about, and those waiting for an answer. */
  const gone = { here: new Set<string>(), elsewhere: new Set<string>() };
  const held = { here: new Set<string>(), elsewhere: new Set<string>() };
  const known = Object.values(before.known).filter((entry) => !entry.gone).length;
  const tooMany = (count: number) => count > deletionsUnasked && count > known / 4;
  const live = (entry: KnownDocument | undefined) => (entry && !entry.gone ? entry : undefined);
  /** The content both sides had before one of them deleted it. An edit beats a deletion. */
  const unedited = (local: LocalDocument, theirs: KnownDocument) =>
    local.hash === (live(state.known[local.id])?.hash ?? theirs.hash) ||
    (!meant.has(local.id) && older(theirs, local.hash));
  let used = 0;
  let space = 0;
  let transfers = 0;
  let more = false;
  /** No upload will pass for the rest of this pass. */
  let closed: Problem | undefined;

  const post = async <T>(body: object) =>
    (await transport.post({ proof: keys.proof, ...body })) as T;

  async function retry<T>(work: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await work();
      } catch (error) {
        const status = statusOf(error);
        if (
          attempt === attempts ||
          error instanceof Untrusted ||
          error instanceof Moved ||
          (status !== undefined && status < 500)
        )
          throw error;
        await wait(attempt * 1000);
      }
    }
  }

  const nextAfter = (base: KnownDocument | undefined, hash: string) => {
    const before = base && base.hash !== hash ? [markOf(base.hash), ...base.past] : base?.past;
    return {
      n: (base?.n ?? 0) + 1,
      history: base ? [base.version, ...base.history].slice(0, historyKept) : [],
      past: (before ?? []).filter((mark) => mark !== markOf(hash)).slice(0, historyKept),
    };
  };

  /** Commits a sealed version. */
  async function commit(
    remote: string,
    meta: Meta,
    version: string,
    parent: string | null,
    content: string | null,
  ): Promise<boolean> {
    const sealed = await keys.seal(metaName(remote, version), meta);
    const answer = await retry(() =>
      post<{ seq?: number; conflict?: true; refused?: Problem; missing?: true }>({
        step: 'commit',
        id: remote,
        parent,
        version,
        sealed,
        content,
        deleted: meta.gone !== undefined,
      }),
    );
    if (answer.conflict) throw new Moved();
    if (answer.refused) problems.set(meta.id, answer.refused);
    else if (answer.missing) problems.set(meta.id, 'failed');
    if (answer.seq === undefined) return false;
    state.known[meta.id] = {
      ...meta,
      version,
      ...(meta.gone === 'withdrawn' ? { own: true as const } : {}),
    };
    committed.add(meta.id);
    delete state.pending[meta.id];
    return true;
  }

  async function end(base: KnownDocument, gone: NonNullable<Meta['gone']>): Promise<boolean> {
    const { version: parent, ...meta } = base;
    delete meta.own;
    return commit(
      await keys.name('document:' + base.id),
      { ...meta, ...nextAfter(base, meta.hash), gone },
      randomId(),
      parent,
      null,
    );
  }

  /** Makes what this device has the newest version, on top of `base`. */
  async function push(local: LocalDocument, base: KnownDocument | undefined): Promise<boolean> {
    const { id, title, name, size, hash } = local;
    const remote = await keys.name('document:' + id);
    const held = base && !base.gone && base.hash === hash ? base.content : undefined;
    let content = held;
    if (content === undefined) {
      const blocked = size > documentBytes ? 'large' : closed;
      if (blocked) {
        problems.set(id, blocked);
        return false;
      }
      if (transfers >= transfersPerPass) {
        more = true;
        return false;
      }
      transfers++;
      if (state.pending[id]?.hash !== hash) state.pending[id] = { hash, content: randomId() };
      content = state.pending[id]!.content;
      const sent = await retry(async () => {
        const answer = await post<{ url?: string; conflict?: true; refused?: Problem }>({
          step: 'upload',
          id: remote,
          parent: base?.version ?? null,
          content,
          size: sealedSize(size),
        });
        if (answer.conflict) throw new Moved();
        if (answer.url)
          await transport.put(
            answer.url,
            sealedStream(keys, store, id, remote, content!, size),
            sealedSize(size),
          );
        return answer.refused;
      });
      if (sent) {
        if (sent !== 'full') closed = sent;
        problems.set(id, sent);
        return false;
      }
    }
    // A rename or a move keeps who made the content and when.
    const made = base && base.hash === hash && base.at ? base : local;
    const roomId = local.roomId ?? base?.roomId;
    const about = {
      ...(made.at ? { at: made.at, by: made.by ?? '' } : {}),
      ...(roomId ? { roomId } : {}),
    };
    return commit(
      remote,
      { id, ...nextAfter(base, hash), title, name, size, hash, content, ...about },
      randomId(),
      base?.version ?? null,
      held === undefined ? content : null,
    );
  }

  /** Collects the content of a version, going on where an earlier try stopped. */
  async function fetchContent(known: KnownDocument): Promise<string | undefined> {
    if (transfers >= transfersPerPass) {
      more = true;
      return undefined;
    }
    transfers++;
    const remote = await keys.name('document:' + known.id);
    const key = `${remote}.${known.content}`;
    const part = await store.part(key);
    const total = chunksOf(known.size);
    await retry(async () => {
      const have = await part.size();
      if (known.size > 0 && have === known.size) return;
      let index = Math.min(Math.floor(have / chunkBytes), total - 1);
      const found = await post<{ url?: string; version?: string }>({
        step: 'download',
        id: remote,
      });
      if (!found.url || found.version !== known.version) throw new Moved();
      const answer = await transport.get(found.url, index * sealedChunk);
      if (answer.from !== index * sealedChunk) index = 0;
      await part.truncate(index * chunkBytes);
      const lengthOf = (at: number) => Math.min(chunkBytes, known.size - at * chunkBytes);
      let buffer = new Uint8Array(lengthOf(index) + chunkExtra);
      let filled = 0;
      for await (let bytes of answer.body) {
        while (bytes.length) {
          if (index === total) throw new Untrusted();
          const taken = bytes.subarray(0, buffer.length - filled);
          buffer.set(taken, filled);
          filled += taken.length;
          bytes = bytes.subarray(taken.length);
          if (filled < buffer.length) continue;
          const plain = await keys
            .openBytes(chunkName(remote, known.content, index, total), buffer)
            .catch(() => {
              throw new Untrusted();
            });
          await part.append(plain);
          filled = 0;
          if (++index < total) buffer = new Uint8Array(lengthOf(index) + chunkExtra);
        }
      }
      if (index < total) throw new Error('The connection was lost.');
    });
    return key;
  }

  async function take(known: KnownDocument, title = known.title, name = known.name) {
    const key = await fetchContent(known);
    if (key === undefined) return false;
    changedHere.add(known.id);
    await store.write({ id: known.id, title, name, size: known.size, hash: known.hash }, key);
    state.known[known.id] = known;
    return true;
  }

  const clashTitle = (title: string) => {
    const note = ` (copy from ${device}, ${now().toISOString().slice(0, 10)})`;
    return title.slice(0, 120 - note.length) + note;
  };

  /** What becomes of a document that this device does not list. */
  async function absent(
    id: string,
    dropped: boolean,
    theirs: KnownDocument | undefined,
  ): Promise<boolean> {
    const mine = live(state.known[id]);
    if (dropped) {
      if (theirs && !theirs.gone) {
        // Changed elsewhere since, and an edit beats a deletion.
        if (!(await take(theirs))) return false;
      } else if (theirs) state.known[id] = theirs;
      else if (mine) {
        if (held.here.has(id)) return true;
        if (!approved.has(id)) gone.here.add(id);
        if (!(await end(mine, 'deleted'))) return false;
      }
      confirmed.add(id);
      return true;
    }
    if (mine) {
      if (wanted.has(id) && !theirs?.gone) return take(theirs ?? mine);
      missing.add(id);
      return !theirs;
    }
    if (theirs && !theirs.gone) return take(theirs);
    if (theirs) state.known[id] = theirs;
    return true;
  }

  /** Changed in two places: `head` takes the id and what is here goes on as a copy. */
  async function keepBoth(local: LocalDocument, head: KnownDocument): Promise<boolean> {
    const { id } = local;
    const key = await fetchContent(head);
    if (key === undefined) return false;
    const copy = (await keys.name(`copy:${id}:${local.hash}`)).slice(0, 36);
    const titled = clashTitle(local.title);
    changedHere.add(id).add(copy);
    await store.copy(id, { id: copy, title: titled });
    await store.write(
      { id, title: head.title, name: head.name, size: head.size, hash: head.hash },
      key,
    );
    state.known[id] = head;
    conflicts.push({ id, copy });
    const sent = state.known[copy];
    if (!sent || sent.gone) await push({ ...local, id: copy, title: titled }, sent);
    return true;
  }

  /** True once nothing is left to remember about the version the service has. */
  async function settle(
    id: string,
    local: LocalDocument | undefined,
    dropped: boolean,
    theirs: KnownDocument | undefined,
  ): Promise<boolean> {
    const known = state.known[id];
    if (!local) return absent(id, dropped, theirs);
    if (local.unreadable) return false;
    if (local.stays) {
      const base = theirs ?? known;
      if (base && !base.gone) return end(base, 'withdrawn');
      if (theirs) state.known[id] = theirs;
      return true;
    }
    const changed =
      !known ||
      known.gone !== undefined ||
      local.hash !== known.hash ||
      local.title !== known.title ||
      local.name !== known.name;
    if (!theirs) {
      if (known?.gone === 'withdrawn' && !known.own) return true;
      if (!changed) return true;
      if (known?.gone === 'deleted' && !meant.has(id)) {
        // An old copy of a deleted document came back. It goes where deleted ones wait.
        if (local.hash === known.hash || older(known, local.hash)) {
          if (held.elsewhere.has(id)) return false;
          changedHere.add(id);
          await store.remove(id);
          return true;
        }
      } else if (known && !known.gone && !meant.has(id) && older(known, local.hash))
        return keepBoth(local, known);
      return push(local, known);
    }
    if (theirs.gone) {
      if (theirs.gone === 'deleted') {
        if (!unedited(local, theirs) || kept.has(id)) return push(local, theirs);
        if (held.elsewhere.has(id)) return false;
        if (!approved.has(id)) gone.elsewhere.add(id);
        changedHere.add(id);
        await store.remove(id);
      }
      state.known[id] = theirs;
      return true;
    }
    const agreed = live(known);
    const title = agreed && local.title !== agreed.title ? local.title : theirs.title;
    const name = agreed && local.name !== agreed.name ? local.name : theirs.name;
    const renamed = title !== theirs.title || name !== theirs.name;
    if (local.hash === theirs.hash) {
      if (title !== local.title || name !== local.name) {
        changedHere.add(id);
        await store.rename(id, title, name);
      }
      state.known[id] = theirs;
      return renamed ? push({ ...local, title, name }, theirs) : true;
    }
    if (agreed && local.hash === agreed.hash) {
      if (!(await take(theirs, title, name))) return false;
      return renamed ? push({ ...local, ...theirs, title, name }, theirs) : true;
    }
    const returned = !meant.has(id) && older(theirs, local.hash);
    if (agreed && theirs.hash === agreed.hash && !returned)
      return push({ ...local, title, name }, theirs);
    // The service has the earlier change, or this one went back to what was left behind.
    return keepBoth(local, theirs);
  }

  for (let round = 0; round < rounds; round++) {
    let again = false;
    /** The first version that has to be read again next time. */
    let hold = Infinity;
    const incoming = new Map<string, { seq: number; theirs: KnownDocument }>();
    const distrusted = new Set<string>();
    let cursor = state.cursor;
    for (;;) {
      const page = await retry(() =>
        post<{
          changes: { id: string; seq: number; version: string; sealed: string }[];
          cursor: number;
          more: boolean;
          used: number;
          space: number;
        }>({ step: 'list', cursor }),
      );
      ({ used, space } = page);
      for (const { id: remote, seq, version, sealed } of page.changes) {
        let id = remote;
        try {
          const meta = metaOf(
            await keys.open(metaName(remote, version), sealed).catch(() => {
              throw new Untrusted();
            }),
          );
          id = meta.id;
          if ((await keys.name('document:' + id)) !== remote) throw new Untrusted();
          const known = state.known[id];
          if (known?.version === version) continue;
          // Older than what was agreed on, or not grown out of it.
          if (known) {
            const newer = meta.n - known.n;
            if (
              newer <= 0 ||
              (newer <= meta.history.length && meta.history[newer - 1] !== known.version)
            )
              throw new Untrusted();
          }
          incoming.set(id, { seq, theirs: { ...meta, version } });
        } catch (error) {
          if (!(error instanceof Untrusted)) throw error;
          problems.set(id, 'untrusted');
          distrusted.add(id);
          hold = Math.min(hold, seq);
        }
      }
      cursor = page.cursor;
      if (!page.more) break;
    }
    const local = new Map((await store.list()).map((document) => [document.id, document]));
    // Listed wins over named as deleted, so a document brought back is never removed.
    const dropped = new Set(deleted.filter((id) => !local.has(id)));
    const leaving = [...dropped].filter(
      (id) => !incoming.has(id) && !approved.has(id) && live(state.known[id]),
    );
    const arriving = [...incoming].flatMap(([id, { theirs }]) => {
      const mine = local.get(id);
      const removes =
        theirs.gone === 'deleted' &&
        mine &&
        !mine.stays &&
        !mine.unreadable &&
        unedited(mine, theirs);
      return removes && !approved.has(id) && !kept.has(id) ? [id] : [];
    });
    if (tooMany(new Set([...gone.here, ...leaving]).size))
      for (const id of leaving) held.here.add(id);
    if (tooMany(new Set([...gone.elsewhere, ...arriving]).size))
      for (const id of arriving) held.elsewhere.add(id);
    const ids = [...local.keys(), ...incoming.keys(), ...Object.keys(state.known), ...dropped];
    for (const id of new Set(ids)) {
      if (distrusted.has(id)) continue;
      const change = incoming.get(id);
      let settled = false;
      try {
        settled = await settle(id, local.get(id), dropped.has(id), change?.theirs);
        if (settled && meant.has(id)) acted.add(id);
      } catch (error) {
        if (fatal(error)) throw error;
        if (error instanceof Moved) again = true;
        else problems.set(id, error instanceof Untrusted ? 'untrusted' : 'failed');
      }
      if (!settled && change) hold = Math.min(hold, change.seq);
    }
    state.cursor = Math.max(state.cursor, Math.min(cursor, hold - 1));
    if (!again) break;
    if (round === rounds - 1) more = true;
  }
  return {
    state,
    problems: [...problems].map(([id, problem]) => ({ id, problem })),
    conflicts,
    sent: Object.fromEntries(
      [...committed].filter((id) => !changedHere.has(id)).map((id) => [id, state.known[id]!]),
    ),
    deleted: [...confirmed],
    edited: [...acted],
    missing: [...missing],
    confirm: { here: [...held.here], elsewhere: [...held.elsewhere] },
    used,
    space,
    more,
  };
}

export type RemoteDocument = Pick<
  Meta,
  'id' | 'n' | 'title' | 'name' | 'size' | 'content' | 'at' | 'by' | 'roomId'
> & {
  version: string;
};

/** The documents of the person, for a device that only reads them. */
export async function remoteDocuments(
  keys: Keys,
  post: DocumentTransport['post'],
): Promise<{ documents: RemoteDocument[]; untrusted: number }> {
  const found = new Map<string, Meta & { version: string }>();
  let untrusted = 0;
  let cursor = 0;
  for (;;) {
    const page = (await post({ proof: keys.proof, step: 'list', cursor })) as {
      changes: { id: string; version: string; sealed: string }[];
      cursor: number;
      more: boolean;
    };
    for (const { id: remote, version, sealed } of page.changes) {
      try {
        const meta = metaOf(await keys.open(metaName(remote, version), sealed));
        if ((await keys.name('document:' + meta.id)) !== remote) throw new Untrusted();
        found.set(meta.id, { ...meta, version });
      } catch {
        untrusted++;
      }
    }
    cursor = page.cursor;
    if (!page.more) break;
  }
  return { documents: [...found.values()].filter(({ gone }) => !gone), untrusted };
}

/** The content of one version, opened and checked chunk by chunk. */
export async function documentContent(
  keys: Keys,
  transport: {
    post: DocumentTransport['post'];
    get(url: string): Promise<Uint8Array>;
  },
  { id, version, content, size }: RemoteDocument,
): Promise<Bytes> {
  const remote = await keys.name('document:' + id);
  const found = (await transport.post({ proof: keys.proof, step: 'download', id: remote })) as {
    url?: string;
    version?: string;
  };
  if (!found.url || found.version !== version)
    throw new Error('This document changed. Refresh the list and try again.');
  const sealed = await transport.get(found.url);
  if (sealed.length !== sealedSize(size)) throw new Error('This document could not be checked.');
  const total = chunksOf(size);
  const bytes = new Uint8Array(size);
  for (let index = 0; index < total; index++) {
    const chunk = sealed.slice(index * sealedChunk, (index + 1) * sealedChunk);
    bytes.set(
      await keys.openBytes(chunkName(remote, content, index, total), chunk),
      index * chunkBytes,
    );
  }
  return bytes;
}

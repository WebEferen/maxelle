import {
  diffCount,
  diffLines,
  extractEdits,
  extractSceneEdits,
  newestVersion,
  numberedText,
  parseScene,
  saveVersion,
  sceneText,
  skippedNote,
  type MessageFile,
  extractSheetEdits,
  type WorkDocument,
  type Workspace,
} from '@maxelle/core';
import { kindOf, type AnyWriter } from './kinds.js';
import type { SceneWriter } from './scene-writer.js';
import type { SheetWriter } from './sheet.js';
import type { TextWriter } from './text-writer.js';
import type { Line, Writer } from './writer.js';

/** An editor whose text an agent changes by the numbers of its parts. */
type Paged = Writer | TextWriter;

const restMs = 1200;

interface Host {
  current(): Workspace;
  commit(change: (state: Workspace) => Workspace): Promise<void>;
  bytes(fileId: string): Promise<Uint8Array>;
  keep(name: string, data: Uint8Array, text: string): Promise<MessageFile>;
  /** A picture kept with a document. */
  image(documentId: string, fileId: string): Promise<Blob>;
  addImage(documentId: string, file: File): Promise<string>;
  /** The caret moved or something was written, saved or loaded. */
  changed(documentId: string): void;
  failed(error: unknown): void;
}

export interface OpenDocument {
  readonly id: string;
  readonly writer: AnyWriter;
  /** How many places need it: the window and every agent that writes in it. */
  users: number;
  state: 'saved' | 'changed' | 'saving' | 'failed';
  /** Writes one after another, so an older save never lands after a newer one. */
  saving: Promise<void>;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** How often it changed, to see whether somebody wrote after an agent. */
  changes: number;
}

export const fileNameOf = (title: string, ending = 'docx'): string =>
  (title
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/^[.\s-]+/, '')
    .trim() || 'Document') +
  '.' +
  ending;

/** The documents that are open now. The window shows one, and agents can write in any. */
export class Desk {
  readonly #host: Host;
  readonly #open = new Map<string, Promise<OpenDocument>>();

  constructor(host: Host) {
    this.#host = host;
  }

  #document(id: string): WorkDocument {
    const found = this.#host.current().documents?.find((entry) => entry.id === id);
    if (!found) throw new Error('This document is no longer here.');
    return found;
  }

  async take(id: string): Promise<OpenDocument> {
    let opening = this.#open.get(id);
    if (!opening) {
      opening = this.#load(id);
      this.#open.set(id, opening);
      opening.catch(() => this.#open.delete(id));
    }
    const copy = await opening;
    copy.users++;
    return copy;
  }
  async #load(id: string): Promise<OpenDocument> {
    const { file } = newestVersion(this.#document(id));
    const kind = kindOf(file.name);
    if (!kind) throw new Error('This kind of file cannot be opened here.');
    // Set once the document is open, because opening it is not a change.
    const opened: { copy?: OpenDocument } = {};
    const [make, data] = await Promise.all([
      kind.open({
        name: file.name,
        author: this.#host.current().profile.name || 'Me',
        language: navigator.language,
        changed: () => opened.copy && this.#touched(opened.copy),
        moved: () => this.#host.changed(id),
        failed: this.#host.failed,
        image: (fileId) => this.#host.image(id, fileId),
        addImage: (source) => this.#host.addImage(id, source),
      }),
      this.#host.bytes(file.id).catch(() => {
        throw new Error('This document is on another computer.');
      }),
    ]);
    const writer = make(data);
    await writer.ready();
    const copy: OpenDocument = {
      id,
      writer,
      users: 0,
      state: 'saved',
      saving: Promise.resolve(),
      timer: undefined,
      changes: 0,
    };
    opened.copy = copy;
    return copy;
  }
  #touched(copy: OpenDocument): void {
    copy.state = 'changed';
    copy.changes++;
    clearTimeout(copy.timer);
    copy.timer = setTimeout(() => void this.save(copy).catch(this.#host.failed), restMs);
    this.#host.changed(copy.id);
  }

  /** Keeps what is written now as a version. */
  save(copy: OpenDocument, by = ''): Promise<void> {
    clearTimeout(copy.timer);
    const work = copy.saving.catch(() => {}).then(() => this.#write(copy, by));
    copy.saving = work;
    return work;
  }
  async #write(copy: OpenDocument, by: string): Promise<void> {
    if (copy.state === 'saved') return;
    copy.state = 'saving';
    this.#host.changed(copy.id);
    try {
      const { title } = this.#document(copy.id);
      const data = await copy.writer.save();
      const { name: current } = newestVersion(this.#document(copy.id)).file;
      const name = fileNameOf(title, kindOf(current)?.saveAs(current));
      const file = await this.#host.keep(name, data, copy.writer.text());
      await this.#host.commit((state) => saveVersion(state, copy.id, file, by));
      // Something written during the save waits for the next one.
      if ((copy.state as string) === 'saving') copy.state = 'saved';
    } catch (error) {
      copy.state = 'failed';
      throw error;
    } finally {
      this.#host.changed(copy.id);
    }
  }

  async release(copy: OpenDocument): Promise<void> {
    if (copy.state !== 'saved') await this.save(copy);
    if (--copy.users > 0 || !this.#open.has(copy.id)) return;
    this.#open.delete(copy.id);
    copy.writer.close();
  }
  /** Open with something not saved yet. */
  async busy(id: string): Promise<boolean> {
    const copy = await this.#open.get(id)?.catch(() => undefined);
    return !!copy && copy.state !== 'saved';
  }
  /** The document was deleted, so nothing is saved any more. */
  async forget(id: string): Promise<void> {
    const copy = await this.#open.get(id);
    if (!copy) return;
    clearTimeout(copy.timer);
    copy.state = 'saved';
    this.#open.delete(id);
    copy.writer.close();
  }
  async saveAll(): Promise<void> {
    for (const opening of this.#open.values()) await this.save(await opening);
  }

  /** Lets an agent write while its reply still grows. */
  async edit(id: string, by: string): Promise<AgentSession> {
    const copy = await this.take(id);
    // What the person wrote before stays a version of its own.
    await this.save(copy);
    if (copy.writer.kind === 'scene') return new SceneSession(this, copy, copy.writer, by);
    return copy.writer.kind === 'sheet'
      ? new SheetSession(this, copy, copy.writer, by)
      : new EditSession(this, copy, by);
  }
  file(id: string): MessageFile {
    return newestVersion(this.#document(id)).file;
  }
}

export type AgentSession = EditSession | SheetSession | SceneSession;

const plain = (lines: readonly Line[]) => lines.map(({ text }) => text).join('\n');

export class EditSession {
  readonly #desk: Desk;
  readonly #copy: OpenDocument;
  readonly #by: string;
  readonly #writer: Paged;
  readonly #shown: readonly Line[];
  readonly #seen = new Set<string>();
  readonly #texts: ReadonlySet<string>;
  #changes: ReturnType<Paged['session']> | undefined;
  readonly before: string;
  readonly #from: string;
  #ended = false;
  done = 0;
  skipped = 0;

  constructor(desk: Desk, copy: OpenDocument, by: string) {
    this.#desk = desk;
    this.#copy = copy;
    this.#by = by;
    this.#writer = copy.writer as Paged;
    this.#shown = this.#writer.lines();
    this.before = this.#writer.text();
    this.#from = desk.file(copy.id).id;
    this.#texts = new Set(this.#shown.map(({ id, text }) => id + text));
  }

  get id(): string {
    return this.#copy.id;
  }

  /** The document as the agent gets it. */
  read(marker: string): string {
    return numberedText(
      this.#shown.map(({ text }) => text),
      marker,
    );
  }

  /** Makes the finished changes of a reply once, however often its text comes. */
  follow(reply: string): void {
    for (const edit of extractEdits(reply).edits) {
      const key = JSON.stringify(edit);
      if (this.#seen.has(key)) continue;
      this.#seen.add(key);
      this.#changes ??= this.#writer.session(this.#shown);
      if (this.#changes.apply(edit) === 'done') this.done++;
      else this.skipped++;
    }
    if (this.#changes) this.#mark();
  }
  #mark(): void {
    const writer = this.#writer;
    writer.mark(
      new Set(
        writer
          .lines()
          .filter(({ id, text }) => !this.#texts.has(id + text))
          .map(({ id }) => id),
      ),
    );
  }

  /** The words of a reply without its blocks. */
  rest(reply: string): string {
    return extractEdits(reply).text;
  }

  /** Whatever happened to the reply, what is in the document is kept. Returns the new version. */
  async end(): Promise<MessageFile | undefined> {
    if (this.#ended) return undefined;
    this.#ended = true;
    this.#changes?.end();
    try {
      if (!this.done) return undefined;
      await this.#desk.save(this.#copy, this.#by);
      const { added, removed } = diffCount(
        diffLines(plain(this.#shown), plain(this.#writer.lines())),
      );
      return { ...this.#desk.file(this.#copy.id), change: { from: this.#from, added, removed } };
    } finally {
      await this.#desk.release(this.#copy);
    }
  }
}

/** An agent writing in a spreadsheet. */
export class SheetSession {
  readonly #desk: Desk;
  readonly #copy: OpenDocument;
  readonly #writer: SheetWriter;
  readonly #by: string;
  readonly #session: ReturnType<SheetWriter['session']>;
  readonly #from: string;
  readonly #shown: string;
  /** A spreadsheet takes a change back itself, so there is no text to compare. */
  readonly before = '';
  #ended = false;
  done = 0;
  skipped = 0;

  constructor(desk: Desk, copy: OpenDocument, writer: SheetWriter, by: string) {
    this.#desk = desk;
    this.#copy = copy;
    this.#writer = writer;
    this.#by = by;
    this.#from = desk.file(copy.id).id;
    this.#shown = writer.text();
    this.#session = writer.session();
  }
  get id(): string {
    return this.#copy.id;
  }
  read(marker: string): string {
    return this.#session.read(marker);
  }
  follow(reply: string): void {
    const { done, skipped } = this.#session.follow(reply);
    this.done += done;
    this.skipped += skipped;
  }
  rest(reply: string): string {
    return extractSheetEdits(reply).text;
  }
  async end(): Promise<MessageFile | undefined> {
    if (this.#ended) return undefined;
    this.#ended = true;
    try {
      if (!this.done) return undefined;
      await this.#desk.save(this.#copy, this.#by);
      const { added, removed } = diffCount(diffLines(this.#shown, this.#writer.text()));
      return { ...this.#desk.file(this.#copy.id), change: { from: this.#from, added, removed } };
    } finally {
      await this.#desk.release(this.#copy);
    }
  }
}

/** An agent writing in a presentation or a canvas. */
export class SceneSession {
  readonly #desk: Desk;
  readonly #copy: OpenDocument;
  readonly #writer: SceneWriter;
  readonly #by: string;
  readonly #from: string;
  readonly #seen = new Set<string>();
  readonly #missed: string[] = [];
  /** A block of the newest reply could not be read. */
  #cut = false;
  /** The scene as it was, which is where Undo goes back to. */
  readonly before: string;
  #ended = false;
  done = 0;

  constructor(desk: Desk, copy: OpenDocument, writer: SceneWriter, by: string) {
    this.#desk = desk;
    this.#copy = copy;
    this.#writer = writer;
    this.#by = by;
    this.#from = desk.file(copy.id).id;
    this.before = writer.text();
  }
  get id(): string {
    return this.#copy.id;
  }
  get skipped(): number {
    return this.#missed.length + (this.#cut ? 1 : 0);
  }
  /** Goes into the reply, so the person sees it and the agent knows it next time. */
  note(): string {
    const cut = this.#cut ? ['part of a block could not be read'] : [];
    return skippedNote([...this.#missed, ...cut]);
  }
  read(marker: string): string {
    return sceneText(parseScene(this.before), marker);
  }
  /** Makes each finished operation once, however often the growing reply comes. */
  follow(reply: string): void {
    const { ops, cut } = extractSceneEdits(reply);
    this.#cut = cut;
    const fresh = ops.filter((op, index) => {
      const key = index + JSON.stringify(op);
      return !this.#seen.has(key) && !!this.#seen.add(key);
    });
    if (!fresh.length) return;
    const { changed, skipped } = this.#writer.apply(fresh);
    this.done += changed;
    this.#missed.push(...skipped);
  }
  rest(reply: string): string {
    return extractSceneEdits(reply).text;
  }
  async end(): Promise<MessageFile | undefined> {
    if (this.#ended) return undefined;
    this.#ended = true;
    try {
      if (!this.done) return undefined;
      await this.#desk.save(this.#copy, this.#by);
      const change = { from: this.#from, added: this.done, removed: 0 };
      return { ...this.#desk.file(this.#copy.id), change };
    } finally {
      await this.#desk.release(this.#copy);
    }
  }
}

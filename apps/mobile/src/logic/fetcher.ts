import {
  askFile,
  dropFileAsk,
  fileKind,
  fileReady,
  type MessageFile,
  type Workspace,
} from '@maxelle/core';
import type { FileStore } from './attachments.js';
import type { PhoneStore, Storage } from './store.js';

export type Fetching = { state: 'waiting'; from: string } | { state: 'failed'; error: string };

export interface FetcherOptions {
  store: PhoneStore;
  storage: Storage;
  files: FileStore;
  /** Gives the file as base64, or nothing when it is no longer there. */
  take(id: string, parts: number): Promise<string | undefined>;
  /** Sends what was just asked for. */
  sync(): void;
}

const key = 'wantedFiles';

export const fileOf = (workspace: Workspace, id: string): MessageFile | undefined =>
  workspace.rooms
    .flatMap((room) => room.messages.flatMap((message) => message.files ?? []))
    .find((file) => file.id === id);

/** Gets files from the computer. It takes only what was asked for on this phone. */
export class Fetcher {
  private readonly wanted = new Set<string>();
  private readonly taking = new Set<string>();
  private readonly renewed = new Set<string>();
  /** Asks that are still being written. */
  private readonly asking = new Set<string>();
  private readonly errors = new Map<string, string>();
  private files: Readonly<Record<string, Fetching>> = {};
  private readonly listeners = new Set<() => void>();
  private readonly options: FetcherOptions;

  constructor(options: FetcherOptions) {
    this.options = options;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = (): Readonly<Record<string, Fetching>> => this.files;

  async load(): Promise<void> {
    const saved = await this.options.storage.read(key).catch(() => null);
    for (const id of saved ? (JSON.parse(saved) as string[]) : []) this.wanted.add(id);
    this.check();
  }

  private save(): void {
    void this.options.storage
      .write({ [key]: this.wanted.size ? JSON.stringify([...this.wanted]) : null })
      .catch(() => {});
  }

  private done(id: string): void {
    this.errors.delete(id);
    this.renewed.delete(id);
    if (this.wanted.delete(id)) this.save();
  }

  private drop(id: string): void {
    void this.options.store.update((next) => dropFileAsk(next, id)).catch(() => {});
  }

  private ask(id: string): void {
    this.asking.add(id);
    void this.options.store
      .update((next) => askFile(next, id))
      .then(() => this.options.sync())
      .catch(() => {})
      .finally(() => this.asking.delete(id));
  }

  get(file: MessageFile): void {
    const { id, name } = file;
    if (this.options.files.uri(file)) return;
    this.errors.delete(id);
    this.renewed.delete(id);
    this.wanted.add(id);
    this.save();
    if (!fileKind(name)) this.errors.set(id, 'This kind of file is not supported.');
    else if (!fileReady(this.options.store.view.workspace.fileAsks?.find((ask) => ask.id === id)))
      this.ask(id);
    this.check();
  }

  cancel(id: string): void {
    this.done(id);
    this.drop(id);
    this.check();
  }

  /** Called after every change of the workspace. */
  check(): void {
    const { store, files } = this.options;
    const workspace = store.view.workspace;
    const next: Record<string, Fetching> = {};
    for (const id of [...this.wanted]) {
      const file = fileOf(workspace, id);
      if (!file || files.uri(file)) {
        this.done(id);
        this.drop(id);
        continue;
      }
      const ask = workspace.fileAsks?.find((entry) => entry.id === id);
      const error = this.errors.get(id) ?? (ask?.state === 'failed' ? ask.error : undefined);
      if (error !== undefined || ask?.state === 'failed') {
        next[id] = { state: 'failed', error: error || 'The computer could not send it.' };
        continue;
      }
      // Another device of this person took it or gave it up. It can be asked for again.
      if (!ask && !this.asking.has(id)) {
        this.done(id);
        continue;
      }
      next[id] = { state: 'waiting', from: ask?.by?.name ?? 'your computer' };
      if (ask?.state !== 'ready') continue;
      if (fileReady(ask)) void this.receive(file, ask.parts!);
      else if (!this.renewed.has(id)) {
        this.renewed.add(id);
        this.ask(id);
      }
    }
    if (JSON.stringify(next) === JSON.stringify(this.files)) return;
    this.files = next;
    for (const listener of this.listeners) listener();
  }

  private async receive(file: MessageFile, parts: number): Promise<void> {
    const { store, files, take } = this.options;
    const { id } = file;
    if (this.taking.has(id)) return;
    this.taking.add(id);
    try {
      const data = await take(id, parts);
      if (!this.wanted.has(id)) return;
      if (data === undefined) {
        this.errors.set(id, 'The file was no longer there.');
        this.drop(id);
        return;
      }
      await files.write(file, data);
      if (!this.wanted.has(id) || !fileOf(store.view.workspace, id)) return files.remove([id]);
      this.done(id);
      this.drop(id);
    } catch (reason) {
      this.errors.set(id, reason instanceof Error ? reason.message : 'That did not work.');
    } finally {
      this.taking.delete(id);
      this.check();
    }
  }
}

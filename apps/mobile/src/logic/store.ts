import { createWorkspace, parseWorkspace, wireWorkspace, type Workspace } from '@maxelle/core';

export interface Storage {
  read(key: string): Promise<string | null>;
  /** All entries are saved together or not at all. Null removes one. */
  write(entries: Record<string, string | null>): Promise<void>;
}

export interface StoreView {
  status: 'loading' | 'ready' | 'error';
  workspace: Workspace;
  error: string;
}

export type Change = (workspace: Workspace) => Workspace;

const key = 'workspace';

/** The one copy of the workspace on this phone. Changes are saved in the order they were made. */
export class PhoneStore {
  view: StoreView = { status: 'loading', workspace: createWorkspace(), error: '' };
  private tail: Promise<unknown> = Promise.resolve();
  private readonly listeners = new Set<() => void>();
  private readonly storage: Storage;
  private readonly start: () => Workspace;

  constructor(storage: Storage, start: () => Workspace = createWorkspace) {
    this.storage = storage;
    this.start = start;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = (): StoreView => this.view;

  private publish(view: StoreView): void {
    this.view = view;
    for (const listener of this.listeners) listener();
  }

  load(): Promise<void> {
    return this.enqueue(async () => {
      try {
        const saved = await this.storage.read(key);
        const workspace = saved === null ? this.start() : parseWorkspace(JSON.parse(saved));
        this.publish({ status: 'ready', workspace, error: '' });
      } catch {
        // Nothing is written over data that could not be read.
        this.publish({
          ...this.view,
          status: 'error',
          error: 'Your data on this phone could not be read. It has not been changed.',
        });
      }
    });
  }

  update(change: Change): Promise<Workspace> {
    return this.enqueue(async () => {
      if (this.view.status !== 'ready') throw new Error('Your data is not open yet.');
      const next = change(this.view.workspace);
      if (next === this.view.workspace) return next;
      await this.storage.write({ [key]: JSON.stringify(wireWorkspace(next)) });
      this.publish({ ...this.view, workspace: next });
      return next;
    });
  }

  /** Saves a merged workspace, unless something changed here since `before`. */
  async replace(before: Workspace, next: Workspace): Promise<boolean> {
    const saved = await this.update((current) => (current === before ? next : current));
    return saved === next;
  }

  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    const operation = this.tail.then(action);
    this.tail = operation.catch(() => {});
    return operation;
  }
}

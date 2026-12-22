import { createWorkspace, type Workspace } from '@maxelle/core';
import { loadWorkspace, saveWorkspace } from '../bridge/platform.js';

type Change = (workspace: Workspace) => Workspace;
interface Persistence {
  loadWorkspace: typeof loadWorkspace;
  saveWorkspace: typeof saveWorkspace;
}

/** A reload and each local change share one ordered revision history. */
export class WorkspaceStore {
  private snapshot = createWorkspace();
  private revision = 0;
  private tail: Promise<void> = Promise.resolve();
  private stale = false;
  private readonly persistence: Persistence;

  constructor(persistence: Persistence = { loadWorkspace, saveWorkspace }) {
    this.persistence = persistence;
  }
  get current(): Workspace {
    return this.snapshot;
  }
  get conflicted(): boolean {
    return this.stale;
  }

  load(): Promise<void> {
    return this.enqueue(async () => {
      const { workspace, revision } = await this.persistence.loadWorkspace();
      this.snapshot = workspace ?? createWorkspace();
      this.revision = revision;
      this.stale = false;
    });
  }

  update(change: Change, onConflict: () => void): Promise<void> {
    return this.enqueue(async () => {
      if (this.stale)
        throw new Error('This workspace changed in another window. Reload it to continue.');
      const next = change(this.snapshot);
      if (next === this.snapshot) return;
      try {
        const { revision } = await this.persistence.saveWorkspace(next, this.revision);
        this.snapshot = next;
        this.revision = revision;
      } catch (error) {
        if (String(error).includes('revision_conflict')) {
          this.stale = true;
          onConflict();
        }
        throw error;
      }
    });
  }

  /** Resolves once every change made so far is saved or refused. */
  settled(): Promise<void> {
    return this.tail;
  }

  private enqueue(action: () => Promise<void>): Promise<void> {
    const operation = this.tail.then(action);
    // Propagate the individual operation's failure while allowing later retries.
    this.tail = operation.catch(() => {});
    return operation;
  }
}

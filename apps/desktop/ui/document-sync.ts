import {
  documentMark,
  documentsToSync,
  keptFiles,
  type DocumentChange,
  type SyncedDocument,
  type Workspace,
} from '@maxelle/core';

export type DocumentProblem = 'plan' | 'full' | 'busy' | 'large' | 'failed' | 'untrusted';
export interface DocumentPass {
  ticket: string;
  changes: DocumentChange[];
  problems: { id: string; problem: DocumentProblem }[];
  conflicts: { id: string; copy: string }[];
  deleted: string[];
  edited: string[];
  missing: string[];
  confirm: { here: string[]; elsewhere: string[] };
  used: number;
  space: number;
  more: boolean;
}
export interface DocumentSyncRequest {
  documents: SyncedDocument[];
  holds: string[];
  deleted: string[];
  edited: string[];
  fetch: string[];
  answers: { remove: string[]; keep: string[] };
}
export interface DocumentSyncHost {
  current(): Workspace;
  /** Signed in, so the service can be asked. */
  on(): boolean;
  visible(): boolean;
  run(request: DocumentSyncRequest): Promise<DocumentPass>;
  keep(ticket: string, applied: boolean): Promise<void>;
  /** Puts what arrived into the workspace and saves it. False when it has to wait. */
  apply(changes: DocumentChange[], sent: SyncedDocument[]): Promise<boolean>;
  done(acts: { deleted: string[]; edited: string[] }, sent: SyncedDocument[]): Promise<void>;
  changed(): void;
}
export interface DocumentSyncView {
  syncing: boolean;
  error: string;
  /** When a pass last went through, or empty. */
  last: string;
  problems: ReadonlyMap<string, DocumentProblem>;
  /** What each document was when it last agreed with the service. */
  synced: ReadonlyMap<string, string>;
  conflicts: { id: string; copy: string }[];
  missing: string[];
  confirm: { here: string[]; elsewhere: string[] };
  used: number;
  space: number;
}

const settle = 4000;
const every = 5 * 60_000;
const hidden = 30 * 60_000;
const again = 10_000;

const nothing = (): DocumentSyncView => ({
  syncing: false,
  error: '',
  last: '',
  problems: new Map(),
  synced: new Map(),
  conflicts: [],
  missing: [],
  confirm: { here: [], elsewhere: [] },
  used: 0,
  space: 0,
});

/** Runs the document passes of this computer, one at a time. */
export class DocumentSync {
  view = nothing();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  /** Something changed while a pass ran. */
  private behind = false;
  private remove: string[] = [];
  private stay: string[] = [];
  private fetch: string[] = [];
  private readonly host: DocumentSyncHost;

  constructor(host: DocumentSyncHost) {
    this.host = host;
  }

  /** On open, and whenever the sign-in changes. */
  start(): void {
    if (this.host.on()) return this.plan(0);
    clearTimeout(this.timer);
    if (this.view.last || this.view.error) {
      this.view = nothing();
      this.host.changed();
    }
  }

  /** After a change here, once it settles. */
  soon(): void {
    if (this.running) this.behind = true;
    else if (this.host.on()) this.plan(settle);
  }

  /** The answer to the question before many deletions. */
  answer(remove: readonly string[], keep: readonly string[]): Promise<void> {
    this.remove.push(...remove);
    this.stay.push(...keep);
    this.view = { ...this.view, confirm: { here: [], elsewhere: [] } };
    return this.run(true);
  }

  download(ids: readonly string[]): Promise<void> {
    this.fetch.push(...ids);
    this.view = { ...this.view, missing: [] };
    return this.run(true);
  }

  dismiss(copy: string): void {
    this.view = { ...this.view, conflicts: this.view.conflicts.filter((c) => c.copy !== copy) };
    this.host.changed();
  }

  /** `asked` is a click. Then the progress shows. */
  run(asked: boolean): Promise<void> {
    if (!this.host.on()) return Promise.resolve();
    clearTimeout(this.timer);
    if (asked) this.set({ syncing: true });
    if (this.running) {
      this.behind = true;
      return this.running;
    }
    this.behind = false;
    this.running = this.pass().then((wait) => {
      this.running = undefined;
      this.set({ syncing: false });
      this.plan(
        this.behind
          ? Math.min(wait, settle)
          : wait === every && !this.host.visible()
            ? hidden
            : wait,
      );
    });
    return this.running;
  }

  private plan(delay: number): void {
    clearTimeout(this.timer);
    if (this.host.on()) this.timer = setTimeout(() => void this.run(false), delay);
  }

  private set(patch: Partial<DocumentSyncView>): void {
    this.view = { ...this.view, ...patch };
    this.host.changed();
  }

  /** Gives the time until the next pass. */
  private async pass(): Promise<number> {
    const state = this.host.current();
    const sent = documentsToSync(state);
    const { deleted = [], edited = [] } = state.documentSync ?? {};
    const request = {
      documents: sent,
      holds: keptFiles(state),
      deleted,
      edited,
      fetch: this.fetch,
      answers: { remove: this.remove, keep: this.stay },
    };
    try {
      const result = await this.host.run(request);
      let applied = false;
      try {
        applied = !result.changes.length || (await this.host.apply(result.changes, sent));
      } finally {
        await this.host.keep(result.ticket, applied);
      }
      if (!applied) return again;
      this.fetch = this.fetch.filter((id) => !request.fetch.includes(id));
      this.remove = this.remove.filter((id) => !request.answers.remove.includes(id));
      this.stay = this.stay.filter((id) => !request.answers.keep.includes(id));
      await this.host.done(result, sent);
      this.settled(result, sent);
      return result.more ? 1000 : every;
    } catch (error) {
      this.set({
        error: String(error instanceof Error ? error.message : error)
          .replace(/^Error: /, '')
          .replace(/ \(\d{3}\)$/, ''),
      });
      return every;
    }
  }

  private settled(result: DocumentPass, sent: SyncedDocument[]): void {
    const problems = new Map(result.problems.map(({ id, problem }) => [id, problem]));
    const before = new Map(sent.map((document) => [document.id, documentMark(document)]));
    const arrived = new Set(result.changes.map(({ id }) => id));
    const synced = new Map<string, string>();
    for (const document of documentsToSync(this.host.current())) {
      const { id } = document;
      const mark = documentMark(document);
      if (document.stays || problems.has(id)) continue;
      // With more to move, only what arrived or was already agreed is known to be there.
      if (
        arrived.has(id) ||
        (before.get(id) === mark && (!result.more || this.view.synced.get(id) === mark))
      )
        synced.set(id, mark);
    }
    const seen = new Set(result.conflicts.map(({ copy }) => copy));
    this.set({
      error: '',
      last: new Date().toISOString(),
      problems,
      synced,
      conflicts: [
        ...this.view.conflicts.filter(({ copy }) => !seen.has(copy)),
        ...result.conflicts,
      ],
      missing: result.missing,
      confirm: result.confirm,
      used: result.used,
      space: result.space,
    });
  }
}

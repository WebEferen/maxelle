import {
  projectAddFolder,
  projectStep,
  type FolderDiff,
  type FolderProcess,
  type FolderReplyResult,
  type FolderRun,
  type FolderView,
} from '@maxelle/desktop-platform';
import type { ChecklistItem } from '@maxelle/core';
import type { ModelTurn } from '../../../packages/providers/registry.js';

const pollMs = 250;

export interface LiveFolder extends FolderRun {
  id: string;
}

interface Host {
  render(): void;
  fail(error: unknown): void;
  /** A command waits for a yes, or no longer does. */
  asked(roomId: string, ask?: { id: string; text: string; go: boolean }): void;
  /** News of what runs in the background. `redraw` when something came, went or got an address. */
  ran(redraw: boolean): void;
  /** The folder of a chat, or what is in it, may be different. */
  changed(roomId: string): void;
  /** Where there is no folder dialog, the path is typed. */
  askPath(roomId: string): void;
}

/** The folders picked for chats, as this computer knows them. Nothing here is synced. */
export class FolderChats {
  #views = new Map<string, FolderView>();
  #loading = new Map<string, Promise<FolderView>>();
  #live = new Map<string, LiveFolder>();
  #diffs = new Map<string, FolderDiff | null>();
  /** Chats that wait for a yes before their folder goes to a model provider. */
  readonly consents = new Map<string, { agentId: string; provider: string }>();
  readonly #host: Host;
  /** Programs agents left running, in every chat. */
  processes: FolderProcess[] = [];
  #watching = false;
  /** Chats whose list of changes is open. */
  readonly opened = new Set<string>();
  constructor(host: Host) {
    this.#host = host;
  }

  /** Asks about running programs for as long as there is one, or a reply that may start one. */
  async watch(): Promise<void> {
    if (this.#watching) return;
    this.#watching = true;
    try {
      let shown = '';
      for (;;) {
        const { processes = [] } = await projectStep<{ processes?: FolderProcess[] }>(
          'processes',
          {},
        );
        this.processes = processes;
        const now = processes.map(({ id, url }) => id + url).join();
        this.#host.ran(now !== shown);
        shown = now;
        if (!processes.length && !this.#live.size) return;
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    } finally {
      this.#watching = false;
    }
  }

  /** The named program, or every one. */
  async kill(process = ''): Promise<void> {
    const left = await projectStep<{ processes: FolderProcess[] }>('kill', { process });
    this.processes = left.processes;
    this.#host.ran(true);
  }

  of(roomId: string): FolderView | undefined {
    return this.#views.get(roomId);
  }
  live(roomId: string): LiveFolder | undefined {
    return this.#live.get(roomId);
  }
  diffsOf(roomId: string): ReadonlyMap<string, FolderDiff | null> {
    return new Map(
      [...this.#diffs]
        .filter(([key]) => key.startsWith(roomId + '\n'))
        .map(([key, diff]) => [key.slice(roomId.length + 1), diff]),
    );
  }

  #set(roomId: string, view: FolderView): FolderView {
    this.#views.set(roomId, view);
    for (const key of this.#diffs.keys())
      if (key.startsWith(roomId + '\n')) this.#diffs.delete(key);
    this.#host.render();
    this.#host.changed(roomId);
    return view;
  }

  load(roomId: string): Promise<FolderView> {
    const known = this.#views.get(roomId);
    if (known) return Promise.resolve(known);
    let loading = this.#loading.get(roomId);
    if (!loading) {
      loading = projectStep<FolderView>('state', { room: roomId })
        .then((view) => {
          // Left by a window that was reloaded: nothing here follows it any more.
          if (view.run) projectStep('stop', { id: view.run }).catch(() => {});
          return this.#set(roomId, view);
        })
        .finally(() => this.#loading.delete(roomId));
      this.#loading.set(roomId, loading);
    }
    return loading;
  }

  async refresh(roomId: string): Promise<void> {
    this.#set(roomId, await projectStep<FolderView>('state', { room: roomId }));
  }

  /** True when a folder was picked now. */
  async pick(roomId: string): Promise<boolean> {
    try {
      const view = await projectAddFolder(roomId);
      if (!view) return false;
      this.#set(roomId, view);
      return true;
    } catch (error) {
      if (!String(error).includes('Type the path')) throw error;
      this.#host.askPath(roomId);
      return false;
    }
  }

  async typed(roomId: string, path: string): Promise<void> {
    const view = await projectStep<FolderView>('folder', { room: roomId, path });
    this.#set(roomId, view);
  }

  async remove(roomId: string): Promise<void> {
    this.consents.delete(roomId);
    this.#set(roomId, await projectStep<FolderView>('remove', { room: roomId }));
  }

  async allow(roomId: string, provider: string): Promise<void> {
    this.#set(roomId, await projectStep<FolderView>('allow', { room: roomId, provider }));
  }

  async auto(roomId: string, on: boolean): Promise<void> {
    this.#set(roomId, await projectStep<FolderView>('auto', { room: roomId, on }));
  }

  /** One reply with the tools of the folder. Null when it was stopped from elsewhere. */
  async reply(
    roomId: string,
    { provider, model, effort, messages }: ModelTurn,
    list: ChecklistItem[],
    draft: (run: FolderRun) => void,
    stop: AbortSignal,
    /** Tokens after which it stops. */
    most = 0,
  ): Promise<(FolderReplyResult & { stopped?: boolean }) | null> {
    const { id } = await projectStep<{ id: string }>('reply', {
      room: roomId,
      provider,
      model,
      messages,
      list,
      ...(effort ? { effort } : {}),
      ...(most ? { most } : {}),
    });
    let shown = '';
    let asked: string | undefined;
    const halt = () => void projectStep('stop', { id }).catch(() => {});
    stop.addEventListener('abort', halt, { once: true });
    if (stop.aborted) halt();
    try {
      for (;;) {
        const run = await projectStep<FolderRun>('run', { id });
        draft(run);
        const now = [run.state, run.ask?.id, run.steps.length, run.steps.at(-1)].join();
        this.#live.set(roomId, { ...run, id });
        this.watch().catch((error) => this.#host.fail(error));
        if (run.ask?.id !== asked) {
          asked = run.ask?.id;
          const phone = run.ask?.phone;
          this.#host.asked(
            roomId,
            phone ? { id: run.ask!.id, text: phone, go: !run.ask!.command } : undefined,
          );
        }
        if (run.state === 'done') return run.reply!;
        if (run.state === 'stopped')
          return stop.aborted
            ? { text: run.text, thought: run.thought, thoughtSeconds: 0, steps: [], stopped: true }
            : null;
        if (run.state === 'failed') throw new Error(run.error);
        if (now !== shown) {
          shown = now;
          this.#host.render();
        }
        await new Promise((resolve) => setTimeout(resolve, pollMs));
      }
    } finally {
      stop.removeEventListener('abort', halt);
      if (asked) this.#host.asked(roomId);
      this.#live.delete(roomId);
      this.refresh(roomId).catch((error) => this.#host.fail(error));
    }
  }

  async answer(roomId: string, answer: string): Promise<void> {
    const run = this.#live.get(roomId);
    if (!run?.ask) return;
    await projectStep('answer', { id: run.id, ask: run.ask.id, answer });
  }

  toggleList(roomId: string): void {
    if (!this.opened.delete(roomId)) this.opened.add(roomId);
    this.#host.render();
  }

  async toggleDiff(roomId: string, path: string): Promise<void> {
    const key = roomId + '\n' + path;
    if (this.#diffs.delete(key)) return this.#host.render();
    this.#diffs.set(key, null);
    this.#host.render();
    const diff = await projectStep<FolderDiff>('diff', { room: roomId, path });
    if (this.#diffs.has(key)) this.#diffs.set(key, diff);
    this.#host.render();
  }

  /** Returns the files that could not be applied, because the person changed them too. */
  async write(
    roomId: string,
    step: 'accept' | 'discard' | 'undo',
    path: string,
  ): Promise<string[]> {
    const view = await projectStep<FolderView & { conflicts: string[] }>(step, {
      room: roomId,
      path,
    });
    this.#set(roomId, view);
    return view.conflicts;
  }
}

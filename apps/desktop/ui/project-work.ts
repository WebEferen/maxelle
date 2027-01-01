import { projectOfRoom, type Project, type ProjectStep, type Workspace } from '@maxelle/core';
import { codeStep, type FolderDiff } from '@maxelle/desktop-platform';
import type { SessionWork } from '../../../packages/code/github-types.js';
import { fixWords, sendForm } from './views/work-card.js';

/** How long what GitHub said about a pull request is good enough while its chat is open. */
const freshMs = 60_000;

interface Host {
  state(): Workspace;
  render(): void;
  /** The chat got its folder. */
  folder(roomId: string): Promise<void>;
  modal(title: string, body: string): void;
  close(): void;
  notice(text: string): void;
  /** Opens a pull request of a project. */
  pull(projectId: string, number: number): unknown;
  /** Who reads the changes of this conversation with fresh eyes, and with which model. */
  reader(roomId: string): { by: string; provider: string; model: string; effort?: string };
  /** Puts words into the message box. */
  draft(roomId: string, text: string): void;
  /** Something went out, so the board of the project is no longer what it was. */
  sent(
    projectId: string,
    roomId: string,
    step: Pick<ProjectStep, 'what' | 'number' | 'title'>,
  ): void;
  allowed(): boolean;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What the conversations of projects made in copies of their own, and how it is sent. */
export class ProjectWork {
  #works = new Map<string, SessionWork>();
  #read = new Map<string, number>();
  #diffs = new Map<string, FolderDiff | null>();
  #preparing = new Map<string, Promise<void>>();
  /** Why a copy could not be made. */
  #failed = new Map<string, string>();
  /** Who is reading the changes now. */
  #reading = new Map<string, string>();
  readonly opened = new Set<string>();
  readonly #host: Host;
  constructor(host: Host) {
    this.#host = host;
  }

  of = (roomId: string): SessionWork | undefined => {
    const work = this.#works.get(roomId);
    return work?.separate ? work : undefined;
  };
  reading = (roomId: string): string => this.#reading.get(roomId) ?? '';
  preparing = (roomId: string): boolean => this.#preparing.has(roomId);
  failed = (roomId: string): string => this.#failed.get(roomId) ?? '';
  diffsOf(roomId: string): ReadonlyMap<string, FolderDiff | null> {
    return new Map(
      [...this.#diffs]
        .filter(([key]) => key.startsWith(roomId + '\n'))
        .map(([key, diff]) => [key.slice(roomId.length + 1), diff]),
    );
  }

  /** Makes the copy of a conversation while it is already open. A reply waits for it. */
  prepare(project: Project, roomId: string): Promise<void> {
    let work = this.#preparing.get(roomId);
    if (!work) {
      this.#failed.delete(roomId);
      work = codeStep('session', { project: project.id, room: roomId })
        .then(() => this.#host.folder(roomId))
        .then(() => this.refresh(roomId))
        .catch((error: unknown) => void this.#failed.set(roomId, message(error)))
        .finally(() => {
          this.#preparing.delete(roomId);
          this.#host.render();
        });
      this.#preparing.set(roomId, work);
      this.#host.render();
    }
    return work;
  }
  ready = (roomId: string): Promise<void> => this.#preparing.get(roomId) ?? Promise.resolve();

  /** The chat is on screen. */
  look(roomId: string): void {
    if (Date.now() - (this.#read.get(roomId) ?? 0) > freshMs) void this.refresh(roomId);
  }

  async refresh(roomId: string): Promise<void> {
    const project = projectOfRoom(this.#host.state(), roomId);
    if (!project || !this.#host.allowed()) return;
    this.#read.set(roomId, Date.now());
    try {
      const work = await codeStep<SessionWork>('work', { project: project.id, room: roomId });
      const before = this.#works.get(roomId);
      if (JSON.stringify(before) === JSON.stringify(work)) return;
      if (before?.stamp !== work.stamp) this.#forget(roomId);
      this.#works.set(roomId, work);
      this.#host.render();
    } catch (error) {
      console.warn('Code:', message(error));
    }
  }

  #forget(roomId: string): void {
    for (const key of this.#diffs.keys())
      if (key.startsWith(roomId + '\n')) this.#diffs.delete(key);
  }

  async action(action: string, id: string, roomId: string): Promise<unknown> {
    const project = projectOfRoom(this.#host.state(), roomId);
    if (!project) return undefined;
    if (action === 'code-work-again') return this.prepare(project, roomId);
    const work = this.of(roomId);
    if (!work) return undefined;
    if (action === 'code-work-list') {
      if (!this.opened.delete(roomId)) this.opened.add(roomId);
      return this.#host.render();
    }
    if (action === 'code-work-pull')
      return work.pull && this.#host.pull(project.id, work.pull.number);
    if (action === 'code-work-send')
      return this.#host.modal(
        work.pull ? 'Send the new changes' : 'Open a pull request',
        sendForm(work, roomId, project.repo ?? '', this.#title(roomId)),
      );
    if (action === 'code-work-review') return this.#review(project.id, roomId, work);
    if (action === 'code-work-fix') return this.#host.draft(roomId, fixWords(work.review));
    const key = roomId + '\n' + id;
    if (this.#diffs.delete(key)) return this.#host.render();
    this.#diffs.set(key, null);
    this.#host.render();
    try {
      const diff = await codeStep<FolderDiff>('work-diff', { room: roomId, path: id });
      if (this.#diffs.has(key)) this.#diffs.set(key, diff);
    } catch (error) {
      this.#diffs.delete(key);
      throw error;
    } finally {
      this.#host.render();
    }
    return undefined;
  }

  async #review(project: string, roomId: string, { stamp }: SessionWork): Promise<void> {
    if (this.#reading.has(roomId)) return;
    const { by, provider, model, effort } = this.#host.reader(roomId);
    this.#reading.set(roomId, by);
    this.#host.render();
    try {
      const work = await codeStep<SessionWork>('review', {
        project,
        room: roomId,
        by,
        stamp,
        provider,
        model,
        ...(effort ? { effort } : {}),
      });
      this.#works.set(roomId, work);
    } finally {
      this.#reading.delete(roomId);
      this.#host.render();
    }
  }

  #title = (roomId: string): string =>
    (this.#host.state().rooms.find(({ id }) => id === roomId)?.title ?? '').replace(/^#\d+ /, '');

  async submit(form: HTMLFormElement): Promise<void> {
    const roomId = form.dataset.id ?? '';
    const project = projectOfRoom(this.#host.state(), roomId);
    if (!project) return;
    const data = new FormData(form);
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    const problem = form.querySelector<HTMLElement>('[role="alert"]')!;
    const before = this.of(roomId)?.pull;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    problem.textContent = '';
    try {
      const work = await codeStep<SessionWork>('publish', {
        project: project.id,
        room: roomId,
        title: String(data.get('title') ?? '').trim(),
        body: String(data.get('body') ?? '').trim(),
        draft: data.has('draft'),
        stamp: form.dataset.stamp ?? '',
        risks: data.has('risks'),
      });
      this.#works.set(roomId, work);
      this.#host.close();
      this.#host.notice(
        before ? 'The changes are on GitHub.' : `Pull request #${work.pull?.number ?? ''} is open.`,
      );
      if (work.pull)
        this.#host.sent(project.id, roomId, {
          what: before ? 'sent' : 'opened',
          number: work.pull.number,
          title: String(data.get('title') ?? ''),
        });
    } catch (error) {
      problem.textContent = message(error);
      await this.refresh(roomId);
    } finally {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      this.#host.render();
    }
  }
}

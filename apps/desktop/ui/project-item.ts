import {
  agentNote,
  firstTemplates,
  logProject,
  type Project,
  type ProjectStep,
  type Workspace,
} from '@maxelle/core';
import { codeStep } from '@maxelle/desktop-platform';
import type {
  MergeWay,
  ProjectItem,
  ProjectPullView,
  PullReading,
  PullRemark,
  PullVerdict,
} from '../../../packages/code/github-types.js';
import {
  closeForm,
  itemPage,
  mergeForm,
  patchLines,
  type ItemShown,
} from './views/project-item.js';

export interface Helper {
  by: string;
  /** What the person calls the place its model runs in. */
  where: string;
  provider: string;
  model: string;
  effort?: string;
}
interface Host {
  commit(change: (state: Workspace) => Workspace): Promise<unknown>;
  render(): void;
  refreshed(): void;
  modal(title: string, body: string): void;
  close(): void;
  notice(text: string): void;
  /** Who reads and writes here. Somebody else than the author when a conversation made it. */
  helper(roomId: string): Helper;
  /** Puts words into the message box of a conversation and opens it. */
  pass(roomId: string, text: string): void;
  /** The lists of the project are no longer what they were. */
  changed(projectId: string): void;
}
type Open = Omit<ItemShown, 'project' | 'helper'> & { repo: string; projectId: string };

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** One issue or pull request of a project. Nothing leaves it without a click of the person. */
export class ItemDesk {
  #open: Open | undefined;
  #reading: Promise<void> | undefined;
  readonly #host: Host;
  constructor(host: Host) {
    this.#host = host;
  }

  leave(): void {
    this.#open = undefined;
  }
  view(project: Project): string {
    const open = this.#open;
    if (!open || open.projectId !== project.id) return '';
    const { by, where } = this.#host.helper(open.pull?.room ?? '');
    return itemPage({ ...open, project, helper: { name: by, where } });
  }

  async open(
    project: Project,
    kind: 'issue' | 'pull',
    number: number,
    title = `#${number}`,
  ): Promise<void> {
    if (!project.repo) return;
    this.#open = {
      projectId: project.id,
      repo: project.repo,
      number,
      kind,
      title,
      item: undefined,
      pull: undefined,
      opened: new Set(),
      line: undefined,
      remarks: [],
      reading: undefined,
      verdict: 'comment',
      reply: { text: '', turn: 0, by: '' },
      working: '',
      problem: '',
    };
    this.#host.render();
    await this.refresh();
  }

  /** The page was opened again. A read that is under way is enough for it. */
  look(): Promise<void> {
    return this.#reading ?? this.refresh();
  }
  refresh(): Promise<void> {
    const reading = this.#read().finally(() => {
      if (this.#reading === reading) this.#reading = undefined;
    });
    this.#reading = reading;
    return reading;
  }
  async #read(): Promise<void> {
    const open = this.#open;
    if (!open) return;
    const { repo, number } = open;
    try {
      const item = await codeStep<ProjectItem>('item', { repo, number });
      const pull =
        item.kind === 'pull'
          ? await codeStep<ProjectPullView>('pull', { repo, number })
          : undefined;
      if (this.#open !== open) return;
      // What was written about lines that are gone moves into the answer, so it is not lost.
      const there = new Set(
        pull?.files.flatMap(({ path, patch }) =>
          patchLines(patch).map(({ side, line }) => `${side}:${line}:${path}`),
        ),
      );
      const held = (one: PullRemark) => there.has(`${one.side}:${one.line}:${one.path}`);
      const gone = open.pull?.head === pull?.head ? [] : open.remarks.filter((one) => !held(one));
      if (gone.length) {
        open.remarks = open.remarks.filter(held);
        this.#fill([this.#typed(), ...gone.map(said)].filter(Boolean).join('\n\n'), open.reply.by);
      }
      if (!open.pull && pull && pull.files.length <= 3)
        open.opened = new Set(pull.files.map(({ path }) => path));
      Object.assign(open, { item, pull, kind: item.kind });
    } catch (error) {
      open.problem = message(error);
    }
    if (this.#open === open) this.#host.refreshed();
  }

  #typed = (): string =>
    document.querySelector<HTMLTextAreaElement>('#project-reply [name="body"]')?.value.trim() ?? '';
  #fill(text: string, by: string): void {
    const open = this.#open!;
    open.reply = { text, by, turn: open.reply.turn + 1 };
  }

  async #work(label: string, work: (open: Open) => Promise<void>): Promise<void> {
    const open = this.#open;
    if (!open || open.working) return;
    open.working = label;
    open.problem = '';
    this.#host.render();
    try {
      await work(open);
    } catch (error) {
      open.problem = message(error);
    } finally {
      open.working = '';
      if (this.#open === open) this.#host.render();
    }
  }

  async action(action: string, id: string, project: Project): Promise<unknown> {
    const open = this.#open;
    if (!open) return undefined;
    const host = this.#host;
    if (action === 'item-file') {
      const opened = new Set(open.opened);
      if (!opened.delete(id)) opened.add(id);
      open.opened = opened;
    } else if (action === 'item-line') {
      const [, side, line, path] = /^(new|old):(\d+):(.+)$/s.exec(id) ?? [];
      const at = open.line;
      const same = at && at.path === path && at.line === Number(line) && at.side === side;
      open.line =
        !path || same ? undefined : { path, line: Number(line), side: side as PullRemark['side'] };
      host.render();
      if (open.line)
        document.querySelector<HTMLTextAreaElement>('#project-remark textarea')?.focus();
      return undefined;
    } else if (action === 'item-drop')
      open.remarks = open.remarks.filter((_, index) => index !== Number(id));
    else if (action === 'item-verdict') open.verdict = id as PullVerdict;
    else if (action === 'item-template') {
      const found = (project.templates ?? firstTemplates).find((one) => one.id === id);
      if (found) this.#fill(found.text, '');
      host.render();
      document.querySelector<HTMLTextAreaElement>('#project-reply textarea')?.focus();
      return undefined;
    } else if (action === 'item-merge' && open.pull)
      return host.modal(`Merge #${open.number}?`, mergeForm(open.pull, open.number, open.repo));
    else if (action === 'item-close')
      return host.modal(`Close #${open.number}?`, closeForm(open.kind, open.number));
    else if (action === 'item-read') return this.#review();
    else if (action === 'item-draft') return this.#draft(project);
    else if (action === 'item-fix' && open.pull?.room) {
      const words = [this.#typed(), ...open.remarks.map(said)].filter(Boolean);
      if (!words.length) {
        open.problem = 'Write what should change first, or choose a line.';
        return host.render();
      }
      return host.pass(
        open.pull.room,
        `Look at these remarks about #${open.number} and fix those that are right:\n${words.map((one) => `- ${one}`).join('\n')}`,
      );
    }
    return host.render();
  }

  #review(): Promise<void> {
    const { by, provider, model, effort } = this.#host.helper(this.#open?.pull?.room ?? '');
    return this.#work(`${by} is reading the changes`, async (open) => {
      const { repo, number, pull } = open;
      if (!pull) return;
      const reading = await codeStep<PullReading>('pull-read', {
        repo,
        number,
        head: pull.head,
        by,
        provider,
        model,
        ...(effort ? { effort } : {}),
      });
      const lines = new Set(
        pull.files.flatMap(({ path, patch }) =>
          patchLines(patch).flatMap(({ side, line }) =>
            side === 'new' && line ? [`${line}:${path}`] : [],
          ),
        ),
      );
      const on = reading.findings.filter(({ path, line }) => lines.has(`${line}:${path}`));
      const beside = reading.findings.filter((one) => !on.includes(one));
      open.reading = reading;
      open.remarks = [
        ...open.remarks,
        ...on.map(({ path, line, text }) => ({ path, line, side: 'new' as const, text, by })),
      ].slice(0, 50);
      if (beside.length)
        this.#fill([this.#typed(), ...beside.map(said)].filter(Boolean).join('\n\n'), by);
    });
  }

  #draft(project: Project): Promise<void> {
    const { by, provider, model, effort } = this.#host.helper(this.#open?.pull?.room ?? '');
    const typed = this.#typed();
    const template = (project.templates ?? firstTemplates).find(
      ({ text }) => text.trim() === typed,
    );
    return this.#work(`${by} is writing an answer`, async ({ repo, number }) => {
      const { text } = await codeStep<{ text: string }>('reply-draft', {
        repo,
        number,
        template: template?.text ?? '',
        wish: template ? '' : typed.slice(0, 4000),
        provider,
        model,
        ...(effort ? { effort } : {}),
      });
      // The person may have gone on writing meanwhile, and their words win.
      if (this.#typed() === typed) this.#fill(text, by);
      else throw new Error(`You went on writing, so the answer of ${by} was left out.`);
    });
  }

  async #done(what: ProjectStep['what'], by: string, open: Open, notice: string): Promise<void> {
    const { projectId, number, item, title } = open;
    await this.#host.commit((state) =>
      logProject(state, projectId, { what, number, title: item?.title ?? title, by }),
    );
    this.#host.notice(notice);
    this.#host.changed(projectId);
  }

  async submit(form: HTMLFormElement, project: Project): Promise<void> {
    const open = this.#open;
    if (!open) return;
    const data = new FormData(form);
    const { repo, number, pull } = open;
    if (form.id === 'project-remark') {
      const text = String(data.get('text') ?? '').trim();
      if (text && open.line) open.remarks = [...open.remarks, { ...open.line, text, by: '' }];
      open.line = undefined;
      return this.#host.render();
    }
    if (form.id === 'project-reply') return this.#answer(project);
    const problem = form.querySelector<HTMLElement>('[role="alert"]')!;
    const button = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    problem.textContent = '';
    try {
      const merging = form.id === 'project-merge' && pull;
      if (merging)
        await codeStep('merge', {
          repo,
          number,
          head: pull.head,
          base: pull.base,
          way: data.get('way') as MergeWay,
        });
      else await codeStep('close', { repo, number, reason: data.get('reason') ?? 'not_planned' });
      this.#host.close();
      await this.#done(
        merging ? 'merged' : 'closed',
        '',
        open,
        merging ? `#${number} is merged into ${pull.base}.` : `#${number} is closed.`,
      );
    } catch (error) {
      problem.textContent = message(error);
    } finally {
      button.disabled = false;
      button.removeAttribute('aria-busy');
      await this.refresh();
    }
  }

  async #answer(project: Project): Promise<void> {
    const typed = this.#typed();
    await this.#work('Sending to GitHub', async (open) => {
      const { repo, number, pull, remarks, verdict, reply } = open;
      const helpers = [...new Set([reply.by, ...remarks.map(({ by }) => by)].filter(Boolean))];
      const body = [typed, helpers.length && !project.unsigned ? agentNote : '']
        .filter(Boolean)
        .join('\n\n');
      if (!typed && !remarks.length && verdict !== 'approve')
        throw new Error('Write something first.');
      const review = pull && (verdict !== 'comment' || remarks.length);
      try {
        if (review)
          await codeStep('pull-review', {
            repo,
            number,
            head: pull.head,
            verdict: pull.own ? 'comment' : verdict,
            body,
            remarks: remarks.map(({ path, line, side, text }) => ({ path, line, side, text })),
          });
        else await codeStep('comment', { repo, number, body });
      } catch (error) {
        // What was typed stays, and new changes show beside it.
        this.#fill(typed, reply.by);
        await this.refresh();
        throw error;
      }
      open.remarks = [];
      open.verdict = 'comment';
      this.#fill('', '');
      await this.#done(
        review ? 'reviewed' : 'commented',
        helpers.join(', '),
        open,
        'It is on GitHub.',
      );
      await this.refresh();
    });
  }
}

const said = ({ path, line, text }: { path: string; line: number; text: string }) =>
  `${path}${line ? ':' + line : ''}: ${text}`;

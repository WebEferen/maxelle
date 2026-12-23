import * as core from '@maxelle/core';
import { codeAddFolder, codeStep } from '@maxelle/desktop-platform';
import { otherAssistant } from '@maxelle/providers/catalog';
import type { CodeDiff, CodeProject, CodeState, CodeTask } from '../../../packages/code/types.js';
import type { Plan } from '../../../packages/sync/plan.js';
import { escapeText as e } from './view-helpers.js';
import * as view from './views/code.js';
import { providerNames } from './views/models.js';

interface Context {
  current(): core.Workspace;
  plan(): Plan;
  /** The Code page is on screen. */
  here(): boolean;
  root: HTMLElement;
  render(): void;
  go(): void;
  modal(title: string, body: string): void;
  close(): void;
  notice(message: string, openId?: undefined, kind?: 'info' | 'error'): void;
  announce(message: string): void;
  open(url: string): void;
  fail(error: unknown): void;
}

export interface CodeBridge {
  step<T>(name: string, body?: object): Promise<T>;
  /** Opens the folder dialog where there is one. */
  addFolder(): Promise<{ project: string } | null>;
  /** True where the folder comes from a dialog. */
  dialog: boolean;
}

const host: CodeBridge = {
  step: codeStep,
  addFolder: codeAddFolder,
  dialog: /Mac/.test(globalThis.navigator?.platform ?? ''),
};

const enabledKey = 'maxelle.code';
const fast = 800;
const slow = 3000;
const busy = (state: string) => state === 'running' || state === 'waiting';

/** The Code tab. Its projects and tasks live on this computer and never enter the workspace. */
export class CodeTab {
  #context: Context;
  #bridge: CodeBridge;
  #state: CodeState | undefined;
  #task: CodeTask | undefined;
  #open = '';
  #file = '';
  #diff: CodeDiff | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #parts = new Map<string, string>();
  #scrolls = new Map<string, number>();
  #known = new Map<string, string>();
  #asked = '';
  #unfolded = false;
  #pending: { project: string; start: Record<string, unknown> } | undefined;
  on: boolean;

  constructor(context: Context, bridge: CodeBridge = host) {
    this.#context = context;
    this.#bridge = bridge;
    this.on = globalThis.localStorage?.getItem(enabledKey) === 'true';
    context.root.addEventListener(
      'scroll',
      ({ target }) => {
        if (target instanceof HTMLElement && target.dataset.scroll)
          this.#scrolls.set(
            target.dataset.scroll,
            // Kept at the end, new lines stay in sight.
            target.scrollHeight - target.scrollTop - target.clientHeight < 8
              ? -1
              : target.scrollTop,
          );
      },
      { capture: true, passive: true },
    );
    // Kept here, so a page drawn again does not fold the output away.
    context.root.addEventListener(
      'toggle',
      ({ target }) => {
        if (target instanceof HTMLDetailsElement && target.classList.contains('code-check'))
          this.#unfolded = target.open;
      },
      true,
    );
  }

  #listing: Promise<void> | undefined;
  /** The list of tasks, asked for once. */
  load(): Promise<void> {
    if (!this.shown || this.#state) return Promise.resolve();
    return (this.#listing ??= this.#bridge
      .step<CodeState>('state')
      .then((state) => void (this.#state ??= state))
      .finally(() => (this.#listing = undefined)));
  }

  /** Tasks "#" can name, with the providers their project was already sent to. */
  named(loaded: () => void): (CodeProject['tasks'][number] & { providers: string[] })[] {
    if (!this.shown) return [];
    if (!this.#state && !this.#listing) this.load().then(loaded).catch(this.#context.fail);
    return (this.#state?.projects ?? []).flatMap(({ providers, tasks }) =>
      tasks.map((task) => ({ ...task, providers })),
    );
  }

  /** What a conversation may read of a task. */
  report(task: string): Promise<CodeTask> {
    return this.#bridge.step<CodeTask>('task', { task });
  }

  open(task: string): void {
    this.#context.go();
    this.#show(task);
  }

  get shown(): boolean {
    return this.on && this.#context.plan() !== 'basic';
  }

  settings(): string {
    return view.codeSettings(this.#context.plan(), this.on, true);
  }

  async setEnabled(on: boolean): Promise<void> {
    this.on = on;
    localStorage.setItem(enabledKey, String(on));
    if (!on) {
      clearTimeout(this.#timer);
      this.#open = '';
      this.#task = undefined;
      await this.#bridge.step('close');
    }
    this.#context.render();
  }

  view(): string {
    this.#parts.clear();
    if (!this.#open)
      return view.codeList(this.#part('list', view.projectList(this.#state?.projects, new Date())));
    const task = this.#task;
    if (!task || task.id !== this.#open) return view.loadingTask;
    return view.taskPage(task, (name) => this.#part(name, this.#html(name, task)));
  }

  #part(name: string, html: string): string {
    this.#parts.set(name, html);
    return `<div data-code-part="${name}">${html}</div>`;
  }

  #html(name: string, task: CodeTask): string {
    if (name === 'head') return view.taskHead(task);
    if (name === 'ask') return view.askBox(task);
    if (name === 'goal') return view.goalBox(task);
    if (name === 'progress') return view.progressBox(task, this.#unfolded);
    if (name === 'steps') return view.stepsBox(task);
    if (name === 'more') return view.moreBox(task);
    if (name === 'changes') return view.changesBox(task, this.#file, this.#diff);
    return view.processBox(task.processes);
  }

  /** New data goes into the parts that changed, so focus and scrolling stay where they are. */
  #patch(): void {
    if (!this.#context.here()) return;
    const root = this.#context.root;
    const names = [...this.#parts.keys()];
    const task = this.#task;
    if (
      !names.length ||
      (this.#open ? task?.id !== this.#open || !names.includes('head') : !names.includes('list'))
    )
      return this.#context.render();
    for (const name of names) {
      const html =
        task && name !== 'list'
          ? this.#html(name, task)
          : view.projectList(this.#state?.projects, new Date());
      if (html === this.#parts.get(name)) continue;
      const box = root.querySelector<HTMLElement>(`[data-code-part="${name}"]`);
      if (!box) return this.#context.render();
      this.#parts.set(name, html);
      const active = document.activeElement;
      const held = active instanceof HTMLElement && box.contains(active) ? selectorOf(active) : '';
      const typed = box.querySelector('textarea')?.value;
      box.innerHTML = html;
      const field = box.querySelector('textarea');
      if (typed && field) field.value = typed;
      if (held)
        (box.querySelector<HTMLElement>(held) ?? box.querySelector('button'))?.focus({
          preventScroll: true,
        });
    }
    this.rendered();
  }

  /** The app drew the page again: the boxes that scroll go back to where they were. */
  rendered(): void {
    for (const box of this.#context.root.querySelectorAll<HTMLElement>('[data-scroll]')) {
      const at = this.#scrolls.get(box.dataset.scroll!) ?? (box.dataset.scroll === 'diff' ? 0 : -1);
      box.scrollTop = at < 0 ? box.scrollHeight : at;
    }
  }

  /** The person came to the page. */
  opened(): void {
    this.#watch(0);
  }

  #watch(ms: number): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.refresh().catch(this.#context.fail), ms);
  }

  async refresh(): Promise<void> {
    if (!this.shown) return;
    const here = this.#context.here();
    if (here && this.#open) {
      const task = await this.#bridge.step<CodeTask>('task', { task: this.#open });
      if (task.id !== this.#open) return;
      this.#task = task;
      if (this.#file) {
        const change = task.changes.find((entry) => entry.path === this.#file);
        if (!change) this.#file = '';
        else
          this.#diff = await this.#bridge.step<CodeDiff>('diff', {
            task: task.id,
            path: change.path,
          });
      }
      this.#tell(task);
      this.#patch();
      this.#watch(
        busy(task.state) || task.processes.some((p) => p.state === 'running') ? fast : slow,
      );
      return;
    }
    this.#state = await this.#bridge.step<CodeState>('state');
    const tasks = this.#state.projects.flatMap((project) => project.tasks);
    for (const task of tasks) this.#tell(task);
    this.#patch();
    // Away from the page it looks only while something works, to say when it needs the person.
    if (here || tasks.some((task) => busy(task.state))) this.#watch(here ? fast * 2 : slow);
  }

  #tell(task: { id: string; title: string; state: string; ask?: CodeTask['ask'] }): void {
    const before = this.#known.get(task.id);
    this.#known.set(task.id, task.state);
    if (task.ask && task.ask.id !== this.#asked) {
      this.#asked = task.ask.id;
      this.#context.announce('The code task asks you something. ' + task.ask.text);
    }
    if (!before || before === task.state || (this.#open === task.id && this.#context.here()))
      return;
    if (task.state === 'waiting')
      this.#context.notice(`Code asks you something: ${task.title}`, undefined, 'info');
    else if (task.state === 'review')
      this.#context.notice(`Code is ready to look at: ${task.title}`);
  }

  #project(id: string): CodeProject {
    const found = this.#state?.projects.find((entry) => entry.id === id);
    if (!found) throw new Error('This project is no longer here.');
    return found;
  }

  #show(task: string): void {
    this.#open = task;
    this.#task = undefined;
    this.#file = '';
    this.#diff = undefined;
    this.#unfolded = false;
    this.#scrolls.clear();
    this.#context.render();
    window.scrollTo(0, 0);
    this.#watch(0);
  }

  async #newTask(project: string, goal = ''): Promise<void> {
    const { checks } = await this.#bridge.step<{ checks: string[] }>('scripts', { project });
    this.#context.modal(
      'New task',
      view.taskForm(this.#context.current(), this.#state!.projects, project, checks, goal),
    );
  }

  /** A task an agent offered in a conversation: the person still picks the project and starts. */
  async offer(goal: string): Promise<void> {
    this.#open = '';
    this.#context.go();
    this.#state = await this.#bridge.step<CodeState>('state');
    this.#context.render();
    const [project] = this.#state.projects;
    if (project) await this.#newTask(project.id, goal);
    else this.#context.notice('Add a project first, then give it the task.', undefined, 'info');
  }

  async #add(path?: string): Promise<void> {
    const added = path
      ? await this.#bridge.step<{ project: string }>('add', { path })
      : await this.#bridge.addFolder();
    if (!added) return;
    this.#context.close();
    await this.refresh();
  }

  async action(action: string, id: string): Promise<void> {
    const task = this.#open;
    const step = <T>(name: string, body: object = {}) =>
      this.#bridge.step<T>(name, { task, ...body });
    switch (action) {
      case 'code-add':
        if (this.#bridge.dialog) return this.#add();
        return this.#context.modal(
          'Add a project',
          '<form id="code-add-form" class="code-form"><label class="field jx-field"><span class="jx-field__label">Whole path of the folder</span><input class="jx-input" name="path" required maxlength="1024" spellcheck="false"></label><div class="form-actions"><button type="submit" class="jx-button jx-button--primary primary">Add</button></div></form>',
        );
      case 'code-new':
        return this.#newTask(id);
      case 'code-open':
        return this.#show(id);
      case 'code-back':
        this.#open = '';
        this.#context.render();
        return this.refresh();
      case 'code-allow': {
        const pending = this.#pending;
        if (!pending) return;
        await this.#bridge.step('allow-provider', {
          project: pending.project,
          provider: pending.start.provider,
        });
        this.#context.close();
        return 'task' in pending.start ? this.#go(pending.start) : this.#begin(pending);
      }
      case 'code-rules':
        return this.#context.modal('Allowed commands', view.rulesBody(this.#project(id)));
      case 'code-forget':
        await this.#bridge.step('forget-rules', { project: id });
        this.#context.close();
        return this.refresh();
      case 'code-remove':
        return this.#context.modal(
          'Remove this project?',
          view.confirmBody(
            `Its tasks, copies and processes go. The folder ${this.#project(id).path} stays as it is.`,
            'code-remove-yes',
            id,
            'Remove',
          ),
        );
      case 'code-remove-yes':
        await this.#bridge.step('remove', { project: id });
        this.#context.close();
        return this.refresh();
      case 'code-delete':
        return this.#context.modal(
          'Remove this task?',
          view.confirmBody(
            'Its copy and the changes you did not accept go. What you accepted stays.',
            'code-delete-yes',
            task,
            'Remove',
          ),
        );
      case 'code-delete-yes':
        await this.#bridge.step('remove-task', { task: id });
        this.#context.close();
        this.#open = '';
        this.#context.render();
        return this.refresh();
      case 'code-stop':
      case 'code-finish':
        await step(action.slice(5));
        return this.refresh();
      case 'code-answer':
        await step('answer', { ask: this.#task?.ask?.id, answer: id });
        return this.refresh();
      case 'code-diff':
        this.#file = this.#file === id ? '' : id;
        this.#diff = undefined;
        this.#scrolls.delete('diff');
        this.#patch();
        return this.refresh();
      case 'code-file': {
        const file = await step<{ text: string; binary: boolean }>('file', { path: id });
        return this.#context.modal(
          id,
          file.binary
            ? '<p>Not a text file.</p>'
            : `<pre class="code-whole" tabindex="0" aria-label="The file in the copy">${e(file.text)}</pre>`,
        );
      }
      case 'code-accept': {
        const { conflicts } = await step<{ conflicts: string[] }>('accept', id ? { path: id } : {});
        if (conflicts.length)
          this.#context.notice(
            `${conflicts.length === 1 ? conflicts[0] + ' was' : conflicts.length + ' files were'} changed by you since, so left as it was.`,
            undefined,
            'info',
          );
        else this.#context.announce('Accepted.');
        return this.refresh();
      }
      case 'code-undo':
      case 'code-discard':
        await step(action.slice(5), { path: id });
        return this.refresh();
      case 'code-discard-all':
        return this.#context.modal(
          'Discard all changes?',
          view.confirmBody(
            'The copy goes back to how your files were. Your folder is not touched.',
            'code-discard-yes',
            task,
            'Discard',
          ),
        );
      case 'code-discard-yes':
        await this.#bridge.step('discard', { task: id });
        this.#context.close();
        return this.refresh();
      case 'code-url': {
        const url = this.#task?.processes.find((entry) => entry.id === id)?.url;
        if (url) this.#context.open(url);
        return;
      }
      case 'code-process-stop':
      case 'code-process-again':
        await this.#bridge.step(
          action === 'code-process-stop' ? 'stop-process' : 'restart-process',
          {
            process: id,
          },
        );
        return this.refresh();
    }
  }

  /** The model of an agent, as the person chose it for conversations too. */
  #model(agentId: string) {
    const agent =
      this.#context.current().agents.find((entry) => entry.id === agentId) ??
      this.#context.current().agents[0]!;
    const { provider, model, effort } = core.modelFor(this.#context.current(), agent.id);
    const outside = otherAssistant(provider);
    if (outside)
      throw new Error(`${outside.name} cannot work in Code. Choose another agent or model.`);
    return { agent, turn: { provider, model, ...(effort ? { effort } : {}) } };
  }

  async #begin(pending: { project: string; start: Record<string, unknown> }): Promise<void> {
    this.#pending = undefined;
    this.#context.notice('Making a copy of the project…', undefined, 'info');
    const { task } = await this.#bridge.step<{ task: string }>('start', pending.start);
    this.#show(task);
  }

  async #go(next: Record<string, unknown>): Promise<void> {
    this.#pending = undefined;
    await this.#bridge.step('continue', next);
    await this.refresh();
  }

  /** Asks once for a project and a provider before anything is sent. */
  async #consented(project: CodeProject, provider: string, start: Record<string, unknown>) {
    if (provider === 'ollama' || project.providers.includes(provider)) return true;
    this.#pending = { project: project.id, start };
    this.#context.modal(
      'Send code to the model?',
      view.consentBody(
        project.name,
        provider === 'maxelle'
          ? 'Google, through Maxelle’s server'
          : (providerNames[provider] ?? provider),
      ),
    );
    return false;
  }

  async submit(form: HTMLFormElement): Promise<void> {
    const data = new FormData(form);
    const get = (name: string) => String(data.get(name) ?? '').trim();
    if (form.id === 'code-add-form') return this.#add(get('path'));
    if (form.id === 'code-task-form') {
      const project = this.#project(get('project'));
      const { agent, turn } = this.#model(get('agent'));
      const start = {
        project: project.id,
        goal: get('goal'),
        done: get('done'),
        check: get('check'),
        ...turn,
        agent: agent.name,
        instructions: agent.instructions,
        rounds: Number(get('rounds')),
        minutes: Number(get('minutes')),
      };
      if (!(await this.#consented(project, turn.provider, start))) return;
      this.#context.close();
      return this.#begin({ project: project.id, start });
    }
    const task = this.#task;
    if (form.id !== 'code-more-form' || !task) return;
    const named = this.#context.current().agents.find((entry) => entry.name === task.agent);
    const { turn } = this.#model(named?.id ?? '');
    const project = this.#project(task.project);
    const next = { task: task.id, note: get('note'), ...turn };
    if (!(await this.#consented(project, turn.provider, next))) return;
    await this.#go(next);
    form.reset();
  }
}

function selectorOf(element: HTMLElement): string {
  if (element.id) return '#' + CSS.escape(element.id);
  const { action, id, scroll } = element.dataset;
  if (action) return `[data-action="${CSS.escape(action)}"][data-id="${CSS.escape(id ?? '')}"]`;
  if (scroll) return `[data-scroll="${CSS.escape(scroll)}"]`;
  const name = element.getAttribute('name');
  return name ? `[name="${CSS.escape(name)}"]` : element.tagName.toLowerCase();
}

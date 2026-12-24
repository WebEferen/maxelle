import * as core from '@maxelle/core';
import { codeAddFolder, codeStep, native, openLink, webPreview } from '@maxelle/desktop-platform';
import { otherAssistant } from '@maxelle/providers/catalog';
import type {
  CodeChat,
  CodeChatSummary,
  CodeCloudOutline,
  CodeDraft,
  CodeFile,
  CodeFolder,
  CodePlace,
  CodeProject,
  CodeState,
} from '../../../packages/code/types.js';
import type { Plan } from '../../../packages/sync/plan.js';
import { GrowingReply } from './growing-reply.js';
import { CodePane } from './code-pane.js';
import { modelLine } from './model-line.js';
import { ThreadFollow } from './thread-follow.js';
import { escapeText } from './view-helpers.js';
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
  fail(error: unknown): void;
  /** Grows the message field to its text. */
  fit(form: HTMLFormElement): void;
  copy(text: string): Promise<void>;
  /** Files waiting in a message field, and the ones already sent. */
  tray(box: string): string;
  hasTray(box: string): boolean;
  mic(box: string): string;
  files: {
    ready(box: string): Promise<CodeFile[]>;
    sent(box: string): void;
    drop(ids: string[]): void;
    preview(file: CodeFile): Promise<void>;
  };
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
const busy = (state: string) => ['running', 'waiting', 'queued'].includes(state);
const noGoal = (): view.GoalDraft => ({ on: false, check: '', done: '', rounds: 12, minutes: 60 });

/** The Code tab. Its projects and chats live on this computer and never enter the workspace. */
export class CodeTab {
  #context: Context;
  #bridge: CodeBridge;
  #state: CodeState | undefined;
  /** The open project, or none for the list. */
  #project = '';
  /** A chat, `new` or `overview`. */
  #open = 'overview';
  /** In a narrow window the column of the project is a page of its own. */
  #column = false;
  #chat: CodeChat | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #parts = new Map<string, string>();
  #drafts = new Map<string, string>();
  #goals = new Map<string, view.GoalDraft>();
  #agents = new Map<string, string>();
  /** Where a chat that has no message yet would run. */
  #wheres = new Map<string, CodePlace>();
  #checks: string[] = [];
  #folder: CodeFolder | undefined;
  #overview: view.OverviewDraft = { title: '', details: '', instructions: undefined };
  /** The task a new chat is being written for. */
  #forTask = new Map<string, string>();
  #unfolded = new Set<string>();
  #scrolls = new Map<string, number>();
  #follow = new ThreadFollow();
  #followed = '';
  #growing: GrowingReply;
  #writing = new Map<string, () => void>();
  #known = new Map<string, string>();
  #asked = '';
  #pending: Record<string, unknown> | undefined;
  #pane: CodePane;
  on: boolean;

  constructor(context: Context, bridge: CodeBridge = host) {
    this.#context = context;
    this.#bridge = bridge;
    this.#growing = new GrowingReply(
      (chat) => bridge.step<CodeDraft>('draft', { chat }),
      this.#follow,
    );
    this.on = globalThis.localStorage?.getItem(enabledKey) === 'true';
    this.#pane = new CodePane(
      {
        step: (name, body) => bridge.step(name, body),
        chat: () => (this.#chat?.id === this.#open ? this.#chat : undefined),
        here: () => context.here(),
        root: context.root,
        render: () => context.render(),
        patch: () => this.#patch(),
        refresh: () => this.refresh(),
        modal: context.modal,
        close: context.close,
        notice: context.notice,
        announce: context.announce,
        fail: context.fail,
      },
      { native, show: webPreview, outside: openLink },
    );
    const { root } = context;
    root.addEventListener(
      'scroll',
      ({ target }) => {
        if (!(target instanceof HTMLElement)) return;
        if (target.id === 'code-thread') this.#follow.read(target);
        else if (target.dataset.scroll) {
          const end = target.scrollHeight - target.clientHeight - target.scrollTop < 4;
          // Output that is read at its end keeps following it.
          if (end && target.hasAttribute('data-end')) this.#scrolls.delete(target.dataset.scroll);
          else this.#scrolls.set(target.dataset.scroll, target.scrollTop);
          if (target.dataset.scroll !== 'column') this.#pane.place();
        }
      },
      { capture: true, passive: true },
    );
    // Kept here, so a page drawn again does not fold the steps away.
    root.addEventListener(
      'toggle',
      ({ target }) => {
        if (!(target instanceof HTMLDetailsElement) || !target.dataset.fold) return;
        if (target.open) this.#unfolded.add(target.dataset.fold);
        else this.#unfolded.delete(target.dataset.fold);
      },
      true,
    );
    root.addEventListener('input', ({ target }) => this.#typed(target));
    root.addEventListener('change', ({ target }) => {
      if (!(target instanceof HTMLSelectElement)) return;
      if (target.name === 'codeDefaultAgent')
        return void this.#update('project-settings', {
          project: this.#project,
          agent: target.value,
        }).catch(context.fail);
      if (target.name === 'codeWhere') {
        this.#wheres.set(this.#key, target.value === 'cloud' ? 'cloud' : 'here');
        this.#patch();
        return root.querySelector<HTMLSelectElement>('select[name=codeWhere]')?.focus();
      }
      if (target.name !== 'codeAgent') return;
      this.#agents.set(this.#key, target.value);
      this.#patch();
      root.querySelector<HTMLSelectElement>('select[name=codeAgent]')?.focus();
    });
  }

  #typed(target: EventTarget | null): void {
    if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
    if (target.id === 'code-input') return void this.#drafts.set(this.#key, target.value);
    if (target.form?.id === 'code-task-add' && target.name !== '')
      return void (this.#overview[target.name as 'title' | 'details'] = target.value);
    if (target.form?.id === 'code-instructions') {
      this.#overview.instructions = target.value;
      // The button to save appears with the first change.
      return this.#patch();
    }
    if (!target.closest('.code-goal')) return;
    const goal = this.#goal;
    if (target.name === 'check' || target.name === 'done') goal[target.name] = target.value;
    else if (target.name === 'rounds' || target.name === 'minutes')
      goal[target.name] = Number(target.value);
    this.#goals.set(this.#key, goal);
  }

  /** What belongs to one message field: the open chat, or the new one of a project. */
  get #key(): string {
    return this.#open === 'new' ? 'new:' + this.#project : this.#open;
  }

  /** Where files waiting to be sent are kept. */
  get box(): string {
    return 'code:' + this.#key;
  }

  get #goal(): view.GoalDraft {
    const own = this.#goals.get(this.#key);
    if (own) return own;
    const goal = this.#chat?.id === this.#open ? this.#chat.goal : undefined;
    return goal
      ? {
          on: true,
          check: goal.check,
          done: goal.done,
          rounds: goal.rounds,
          minutes: goal.minutes,
        }
      : noGoal();
  }

  /** The agent the next message goes to. */
  get agentId(): string {
    const { agents } = this.#context.current();
    const wanted = [
      this.#agents.get(this.#key),
      this.#chat?.id === this.#open ? this.#chat.agent : undefined,
      this.#projectNow()?.agent,
    ];
    return (
      wanted.find((id) => id && agents.some((agent) => agent.id === id)) ?? agents[0]?.id ?? ''
    );
  }

  get #where(): CodePlace {
    return this.#wheres.get(this.#key) ?? this.#projectNow()?.where ?? 'here';
  }

  #projectNow(): CodeProject | undefined {
    return this.#state?.projects.find((entry) => entry.id === this.#project);
  }

  #listing: Promise<void> | undefined;
  /** The list of chats, asked for once. */
  load(): Promise<void> {
    if (!this.shown || this.#state) return Promise.resolve();
    return (this.#listing ??= this.#bridge
      .step<CodeState>('state')
      .then((state) => void (this.#state ??= state))
      .finally(() => (this.#listing = undefined)));
  }

  /** Chats "#" can name, with the providers their project was already sent to. */
  named(loaded: () => void): (CodeChatSummary & { providers: string[] })[] {
    if (!this.shown) return [];
    if (!this.#state && !this.#listing) this.load().then(loaded).catch(this.#context.fail);
    return (this.#state?.projects ?? []).flatMap(({ providers, chats }) =>
      chats.map((chat) => ({ ...chat, providers })),
    );
  }

  /** What a conversation may read of a chat. */
  async report(id: string): Promise<core.TaskReport> {
    const chat = await this.#bridge.step<CodeChat>('chat', { chat: id });
    const { messages } = chat;
    const check = messages.findLast((message) => message.check)?.check;
    return {
      id,
      title: chat.title,
      updatedAt: chat.updatedAt,
      state: chat.state,
      reason: chat.reason,
      goal: messages.find((message) => message.role === 'user')?.text ?? '',
      plan: messages.findLast((message) => message.plan)?.plan ?? [],
      ...(check ? { lastCheck: check } : {}),
      changes: chat.changes,
      notes: messages.slice(1).flatMap((message) => (message.text ? [message.text] : [])),
    };
  }

  /** Opens a chat from elsewhere in the app. */
  async open(chat: string): Promise<void> {
    this.#context.go();
    this.#state = await this.#bridge.step<CodeState>('state');
    const project = this.#state.projects.find((entry) =>
      entry.chats.some((item) => item.id === chat),
    );
    if (project) this.#show(project.id, chat);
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
      this.#project = '';
      this.#chat = undefined;
      this.#release();
      this.#pane.drop();
      await this.#bridge.step('close');
    }
    this.#context.render();
  }

  view(): string {
    this.#parts.clear();
    if (!this.#project)
      return view.codeList(this.#part('list', view.projectList(this.#state?.projects)));
    const project = this.#projectNow();
    if (!project || !this.#ready()) return view.loadingProject;
    const part = (name: string, className: string) =>
      this.#part(name, this.#html(name, project), className);
    const main =
      this.#open === 'overview'
        ? `<div class="code-scroll">${part('overview', '')}</div>`
        : `<div class="chat-thread" id="code-thread" role="log" aria-label="Messages">${part('thread', 'code-thread-inner')}</div>${part('compose', 'code-compose')}`;
    const side = this.#pane.open(this.#open);
    return `<section class="code-work" data-key="page:code:${project.id}" data-open="${this.#open === 'overview' ? 'overview' : 'chat'}"${this.#column ? ' data-column' : ''}${side ? ` data-pane style="--code-pane:${this.#pane.size}px"` : ''}>
      <nav aria-label="Project">${part('column', 'code-column')}</nav>
      <div class="code-main"><header class="code-head">${part('head', 'code-head-inner')}</header>${main}</div>${
        side
          ? `<div class="code-resize" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Width of the side pane" aria-valuemin="340" aria-valuemax="1000" aria-valuenow="${this.#pane.size}"></div><aside class="code-pane" aria-label="Changes, preview, files and processes"><h1 class="code-head-project code-pane-project">${escapeText(project.name)}</h1>${part('pane', 'code-pane-inner')}</aside>`
          : ''
      }</section>`;
  }

  /** The open chat is here to draw. */
  #ready(): boolean {
    return this.#open === 'new' || this.#open === 'overview' || this.#chat?.id === this.#open;
  }

  #part(name: string, html: string, className = ''): string {
    this.#parts.set(name, html);
    return `<div class="${className}" data-code-part="${name}">${html}</div>`;
  }

  #html(name: string, project: CodeProject): string {
    const chat = this.#chat?.id === this.#open ? this.#chat : undefined;
    if (name === 'list') return view.projectList(this.#state?.projects);
    if (name === 'column') return view.projectColumn(project, this.#open, new Date());
    if (name === 'head')
      return view.mainHead(
        project,
        this.#open === 'overview' ? 'Overview' : (chat?.title ?? 'New chat'),
        chat,
        this.#pane.open(this.#open),
      );
    if (name === 'pane') return chat ? this.#pane.html(chat) : '';
    if (name === 'overview')
      return view.overview(
        project,
        this.#folder,
        this.#context.current().agents,
        this.#overview,
        new Date(),
      );
    const state = this.#context.current();
    const agent = this.agentId;
    if (name === 'thread') return view.thread(state, chat, agent, this.#unfolded);
    return view.composerArea({
      state,
      agent,
      draft: this.#drafts.get(this.#key) ?? '',
      busy: !!chat && busy(chat.state),
      tray: this.#context.tray(this.box),
      mic: this.#context.mic(this.box),
      model: modelLine(state, agent),
      goal: this.#goal,
      checks: this.#checks,
      ...(this.#state?.cloud
        ? {
            place: {
              where: chat?.where ?? this.#where,
              choose: this.#open === 'new',
              cloud: this.#state.cloud,
            },
          }
        : {}),
    });
  }

  /** New data goes into the parts that changed, so focus and scrolling stay where they are. */
  #patch(): void {
    if (!this.#context.here()) return;
    const root = this.#context.root;
    const project = this.#projectNow();
    const names = [...this.#parts.keys()];
    const wanted = !this.#project ? 'list' : this.#open === 'overview' ? 'overview' : 'thread';
    if (!names.includes(wanted) || (this.#project && (!project || !this.#ready())))
      return this.#context.render();
    const log = root.querySelector<HTMLElement>('#code-thread');
    if (log) this.#follow.read(log);
    const at = log?.scrollTop;
    let drawn = false;
    for (const name of names) {
      const html = this.#html(name, project!);
      if (unnumbered(html) === unnumbered(this.#parts.get(name)!)) continue;
      const box = root.querySelector<HTMLElement>(`[data-code-part="${name}"]`);
      if (!box) return this.#context.render();
      // Drawn again, an open menu would close under the pointer. The next look catches up.
      if (box.querySelector('[data-jx-trigger][aria-expanded="true"]')) continue;
      this.#parts.set(name, html);
      const active = document.activeElement;
      const inside = active instanceof HTMLElement && box.contains(active) ? active : null;
      const held = inside ? selectorOf(inside) : '';
      const caret = isField(inside)
        ? ([inside.selectionStart, inside.selectionEnd] as const)
        : undefined;
      box.innerHTML = html;
      drawn = true;
      this.#scroll(box);
      if (!held) continue;
      const next = box.querySelector<HTMLElement>(held);
      next?.focus({ preventScroll: true });
      if (caret && isField(next)) next.setSelectionRange(...caret);
    }
    if (!drawn) return;
    const form = root.querySelector<HTMLFormElement>('#code-compose');
    if (form) this.#context.fit(form);
    if (log && at !== undefined) this.#follow.settle(log, at);
    this.#growing.rendered(root, this.#context.current().agents);
    this.#pane.place();
  }

  #scroll(within: HTMLElement): void {
    for (const box of within.querySelectorAll<HTMLElement>('[data-scroll]'))
      box.scrollTop =
        this.#scrolls.get(box.dataset.scroll!) ??
        (box.hasAttribute('data-end') ? box.scrollHeight : 0);
  }

  /** The app drew the page again: the boxes that scroll go back to where they were. */
  rendered(): void {
    if (!this.#context.here()) {
      this.#pane.place();
      return this.#release();
    }
    const root = this.#context.root;
    this.#scroll(root);
    if (root.querySelector('.code-pane')) this.#pane.resize(this.#pane.size);
    requestAnimationFrame(() => this.#pane.place());
    const log = root.querySelector<HTMLElement>('#code-thread');
    if (log) {
      const shown = `${this.#open}:${this.#chat?.messages.findLast((m) => m.role === 'user')?.id}`;
      // A new message of the person, or another chat, goes to the end.
      if (shown === this.#followed) this.#follow.settle(log, this.#scrolls.get('thread'));
      else this.#follow.toEnd(log);
      this.#followed = shown;
    }
    this.#growing.rendered(root, this.#context.current().agents);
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
    this.#state = await this.#bridge.step<CodeState>('state');
    if (this.#project && !this.#projectNow()) this.#project = '';
    const open = this.#open;
    let chat: CodeChat | undefined;
    if (here && this.#project && open !== 'new' && open !== 'overview') {
      chat = await this.#bridge.step<CodeChat>('chat', { chat: open });
      if (this.#open !== open) return;
      this.#chat = chat;
      if (await this.#pane.update(chat)) this.#context.render();
      if (this.#open !== open) return;
    }
    const chats = this.#state.projects.flatMap((project) => project.chats);
    for (const item of chats) this.#tell(item);
    if (chat?.ask && chat.ask.id !== this.#asked) {
      this.#asked = chat.ask.id;
      this.#context.announce('The agent asks you something. ' + chat.ask.text);
    }
    this.#write(here ? chat : undefined);
    this.#patch();
    const working =
      chats.some((item) => busy(item.state)) ||
      this.#state.processes.some((process) => process.state === 'running');
    // Away from the page it looks only while something works, to say when it needs the person.
    if (here) this.#watch(working ? fast : slow);
    else if (chats.some((item) => busy(item.state))) this.#watch(slow);
  }

  /** Follows the words of the message being written, one message at a time. */
  #write(chat: CodeChat | undefined): void {
    const message =
      chat && busy(chat.state)
        ? chat.messages.findLast((entry) => entry.role === 'assistant' && !entry.text)
        : undefined;
    const key = message ? `${chat!.id}:${message.id}` : '';
    for (const [other, done] of this.#writing)
      if (other !== key) {
        done();
        this.#writing.delete(other);
      }
    if (!key || this.#writing.has(key)) return;
    const written = new Promise<void>((done) => this.#writing.set(key, done));
    void this.#growing.follow(key, chat!.id, () => written);
  }

  #release(): void {
    this.#write(undefined);
  }

  #tell(chat: CodeChatSummary): void {
    const before = this.#known.get(chat.id);
    this.#known.set(chat.id, chat.state);
    if (!before || before === chat.state || (this.#open === chat.id && this.#context.here()))
      return;
    if (chat.state === 'waiting')
      this.#context.notice(`Code asks you something: ${chat.title}`, undefined, 'info');
    else if (chat.state === 'review')
      this.#context.notice(`Code is ready to look at: ${chat.title}`);
    else if (chat.state === 'idle') this.#context.notice(`Code answered: ${chat.title}`);
  }

  #show(project: string, open: string): void {
    this.#project = project;
    this.#open = open;
    this.#column = false;
    if (this.#chat?.id !== open) this.#chat = undefined;
    this.#followed = '';
    this.#release();
    this.#scrolls.clear();
    this.#context.render();
    window.scrollTo(0, 0);
    this.#watch(0);
  }

  async #enter(project: string, open = 'overview'): Promise<void> {
    this.#checks = [];
    this.#folder = undefined;
    this.#overview = { title: '', details: '', instructions: undefined };
    this.#show(project, open);
    await this.#look(project);
  }

  /** What the folder of the project holds now. */
  async #look(project: string): Promise<void> {
    const [{ checks }, folder] = await Promise.all([
      this.#bridge.step<{ checks: string[] }>('scripts', { project }),
      this.#bridge.step<CodeFolder>('project', { project }),
    ]);
    if (this.#project !== project) return;
    this.#checks = checks;
    this.#folder = folder;
    this.#patch();
  }

  /** A step that answers with the new state. */
  async #update(step: string, body: object): Promise<void> {
    this.#state = await this.#bridge.step<CodeState>(step, body);
    this.#patch();
  }

  /** Work an agent offered in a conversation: the person still picks the project and sends. */
  async offer(goal: string): Promise<void> {
    this.#context.go();
    this.#state = await this.#bridge.step<CodeState>('state');
    const { projects } = this.#state;
    this.#offered = goal;
    if (projects.length === 1) return this.#draftIn(projects[0].id);
    this.#project = '';
    this.#context.render();
    if (projects.length) this.#context.modal('New chat', view.chooseBody(projects));
    else this.#context.notice('Add a project first, then give it the task.', undefined, 'info');
  }

  #offered = '';
  async #draftIn(project: string): Promise<void> {
    this.#drafts.set('new:' + project, this.#offered);
    this.#offered = '';
    this.#context.close();
    await this.#enter(project, 'new');
  }

  async #add(path?: string): Promise<void> {
    const added = path
      ? await this.#bridge.step<{ project: string }>('add', { path })
      : await this.#bridge.addFolder();
    if (!added) return;
    this.#context.close();
    this.#state = await this.#bridge.step<CodeState>('state');
    await this.#enter(added.project);
  }

  async action(action: string, id: string): Promise<void> {
    const chat = this.#open;
    const step = <T>(name: string, body: object = {}) =>
      this.#bridge.step<T>(name, { chat, ...body });
    switch (action) {
      case 'code-add':
        if (this.#bridge.dialog) return this.#add();
        return this.#context.modal(
          'Add a project',
          '<form id="code-add-form" class="code-form"><label class="field jx-field"><span class="jx-field__label">Whole path of the folder</span><input class="jx-input" name="path" required maxlength="1024" spellcheck="false"></label><div class="form-actions"><button type="submit" class="jx-button jx-button--primary primary">Add</button></div></form>',
        );
      case 'code-project':
        return this.#enter(id);
      case 'code-back':
        this.#project = '';
        this.#release();
        this.#context.render();
        return this.refresh();
      case 'code-new':
        this.#show(this.#project, 'new');
        return this.#context.root.querySelector<HTMLElement>('#code-input')?.focus();
      case 'code-chat':
        return this.#show(this.#project, id);
      case 'code-overview':
        this.#show(this.#project, 'overview');
        return this.#look(this.#project);
      case 'code-column':
        this.#column = true;
        this.#context.render();
        return this.#context.root.querySelector<HTMLElement>('.code-new')?.focus();
      case 'code-task': {
        const task = this.#projectNow()?.tasks.find((entry) => entry.id === id);
        if (task?.chat) return this.#show(this.#project, task.chat);
        return this.#show(this.#project, 'overview');
      }
      case 'code-task-start': {
        const task = this.#taskOf(id);
        if (!task) return;
        const { agent, turn } = this.#model();
        return this.#send({
          project: this.#project,
          task: id,
          text: taskText(task),
          ...turn,
          agent: agent.id,
          agentName: agent.name,
          instructions: agent.instructions,
          ...(this.#state?.cloud ? { where: this.#projectNow()?.where ?? 'here' } : {}),
        });
      }
      case 'code-task-until': {
        const task = this.#taskOf(id);
        if (!task) return;
        const key = 'new:' + this.#project;
        this.#drafts.set(key, taskText(task));
        this.#forTask.set(key, id);
        this.#goals.set(key, { ...noGoal(), on: true, check: this.#checks[0] ?? '' });
        this.#show(this.#project, 'new');
        return this.#context.root.querySelector<HTMLElement>('.code-goal [name=check]')?.focus();
      }
      case 'code-task-done':
        return this.#update('task-edit', { task: id, done: this.#taskOf(id)?.state !== 'done' });
      case 'code-task-edit': {
        const task = this.#taskOf(id);
        if (task) this.#context.modal('Edit the task', view.taskBody(task));
        return;
      }
      case 'code-task-remove':
        return this.#context.modal(
          'Remove this task?',
          view.confirmBody('Its chat stays.', 'code-task-remove-yes', id, 'Remove'),
        );
      case 'code-task-remove-yes':
        this.#context.close();
        return this.#update('task-remove', { task: id });
      case 'code-run': {
        const { chat: ran } = await this.#bridge.step<{ chat: string }>('run', {
          project: this.#project,
          script: id,
        });
        this.#state = await this.#bridge.step<CodeState>('state');
        return this.#show(this.#project, ran);
      }
      case 'code-offer-in':
        return this.#draftIn(id);
      case 'code-goal': {
        const goal = this.#goal;
        goal.on = !goal.on;
        this.#goals.set(this.#key, goal);
        this.#patch();
        return this.#context.root
          .querySelector<HTMLElement>(goal.on ? '.code-goal [name=check]' : '.code-until')
          ?.focus();
      }
      case 'code-copy': {
        const message = this.#chat?.messages.find((entry) => entry.id === id);
        if (message) await this.#context.copy(message.text);
        return;
      }
      case 'code-attached': {
        const file = this.#chat?.messages
          .flatMap((message) => message.files ?? [])
          .find((entry) => entry.id === id);
        if (file) await this.#context.files.preview(file);
        return;
      }
      case 'code-allow-cloud': {
        const pending = this.#pending;
        if (!pending) return;
        this.#state = await this.#bridge.step<CodeState>('allow-cloud', { project: this.#project });
        this.#context.close();
        return this.#send(pending);
      }
      case 'code-allow': {
        const pending = this.#pending;
        if (!pending) return;
        this.#state = await this.#bridge.step<CodeState>('allow-provider', {
          project: this.#project,
          provider: pending.provider,
        });
        this.#context.close();
        return this.#send(pending, 'text' in pending ? 'send' : 'continue');
      }
      case 'code-rules': {
        const project = this.#projectNow();
        if (project) this.#context.modal('Allowed commands', view.rulesBody(project));
        return;
      }
      case 'code-forget':
        await this.#bridge.step('forget-rules', { project: id });
        if (document.querySelector('#dialog[open]')) this.#context.close();
        return this.refresh();
      case 'code-remove': {
        const project = this.#projectNow();
        if (!project) return;
        return this.#context.modal(
          'Remove this project?',
          view.confirmBody(
            `Its chats, copies and processes go. The folder ${project.path} stays as it is.`,
            'code-remove-yes',
            id,
            'Remove',
          ),
        );
      }
      case 'code-remove-yes': {
        const { files } = await this.#bridge.step<{ files: CodeFile[] }>('remove', { project: id });
        this.#context.files.drop(files.map((file) => file.id));
        this.#context.close();
        this.#pane.drop();
        this.#project = '';
        this.#release();
        this.#context.render();
        return this.refresh();
      }
      case 'code-delete':
        return this.#context.modal(
          'Remove this chat?',
          view.confirmBody(
            'Its copy and the changes you did not accept go. What you accepted stays.',
            'code-delete-yes',
            id,
            'Remove',
          ),
        );
      case 'code-delete-yes': {
        const { files } = await this.#bridge.step<{ files: CodeFile[] }>('remove-chat', {
          chat: id,
        });
        this.#context.files.drop(files.map((file) => file.id));
        this.#context.close();
        this.#pane.drop();
        this.#show(this.#project, 'overview');
        return;
      }
      case 'code-stop':
        await step('stop');
        return this.refresh();
      case 'code-answer':
        await step('answer', { ask: this.#chat?.ask?.id, answer: id });
        return this.refresh();
      case 'code-again':
        await this.#bridge.step('run', { project: this.#project, script: this.#chat?.script });
        return this.refresh();
      case 'code-continue': {
        const { agent, turn } = this.#model();
        return this.#send(
          {
            chat,
            ...turn,
            agent: agent.id,
            agentName: agent.name,
            instructions: agent.instructions,
          },
          'continue',
        );
      }
      default:
        await this.#pane.action(action, id);
    }
  }

  #taskOf(id: string) {
    return this.#projectNow()?.tasks.find((task) => task.id === id);
  }

  /** The model of the agent, as the person chose it for conversations too. */
  #model() {
    const state = this.#context.current();
    const id = this.agentId;
    const agent = state.agents.find((entry) => entry.id === id) ?? state.agents[0]!;
    const { provider, model, effort } = core.modelFor(state, agent.id);
    const outside = otherAssistant(provider);
    if (outside)
      throw new Error(`${outside.name} cannot work in Code. Choose another agent or model.`);
    return { agent, turn: { provider, model, ...(effort ? { effort } : {}) } };
  }

  /** Asks once for a project and a provider before anything is sent. */
  async #send(body: Record<string, unknown>, step = 'send'): Promise<void> {
    const project = this.#projectNow();
    if (!project) return;
    const provider = String(body.provider);
    if (provider !== 'ollama' && !project.providers.includes(provider)) {
      this.#pending = body;
      return this.#context.modal(
        'Send code to the model?',
        view.consentBody(
          project.name,
          provider === 'maxelle'
            ? 'Google, through Maxelle’s server'
            : (providerNames[provider] ?? provider),
        ),
      );
    }
    if (body.where === 'cloud' && !project.cloud) {
      this.#pending = body;
      const about = await this.#bridge.step<CodeCloudOutline>('cloud-outline', {
        project: project.id,
      });
      return this.#context.modal('Copy to the cloud?', view.cloudBody(project.name, about));
    }
    this.#pending = undefined;
    const sent = await this.#bridge.step<{ chat?: string }>(step, body);
    if (step === 'send') {
      const from = this.#key;
      const box = this.box;
      const goal = this.#goal;
      const agent = this.agentId;
      this.#drafts.delete(from);
      this.#forTask.delete(from);
      this.#goals.delete(from);
      this.#agents.delete(from);
      this.#wheres.delete(from);
      this.#context.files.sent(box);
      this.#followed = '';
      this.#open = sent.chat!;
      this.#goals.set(this.#key, goal);
      this.#agents.set(this.#key, agent);
      this.#chat = await this.#bridge.step<CodeChat>('chat', { chat: this.#open });
      this.#context.render();
    }
    await this.refresh();
  }

  async submit(form: HTMLFormElement): Promise<void> {
    if (form.id === 'code-add-form')
      return this.#add(String(new FormData(form).get('path') ?? '').trim());
    const value = (name: string) => String(new FormData(form).get(name) ?? '').trim();
    if (form.id === 'code-task-add') {
      const title = value('title');
      if (!title) return form.querySelector<HTMLInputElement>('[name=title]')?.focus();
      const details = value('details');
      this.#overview.title = this.#overview.details = '';
      await this.#update('task-add', { project: this.#project, title, details });
      return this.#context.announce('Task added.');
    }
    if (form.id === 'code-task-edit') {
      const body = { task: form.dataset.task, title: value('title'), details: value('details') };
      this.#context.close();
      return this.#update('task-edit', body);
    }
    if (form.id === 'code-instructions') {
      const instructions = value('instructions');
      this.#overview.instructions = undefined;
      await this.#update('project-settings', { project: this.#project, instructions });
      return this.#context.announce('Saved.');
    }
    if (form.id === 'code-preview-form')
      return this.#pane.go(String(new FormData(form).get('address') ?? ''));
    if (form.id !== 'code-compose') return;
    const project = this.#projectNow();
    if (!project) return;
    const chat = this.#chat?.id === this.#open ? this.#chat : undefined;
    if (chat && busy(chat.state))
      return this.#context.notice('Please wait for the current reply.', undefined, 'info');
    const text = (this.#drafts.get(this.#key) ?? '').trim();
    if (!text && !this.#context.hasTray(this.box)) return;
    const goal = this.#goal;
    if (goal.on && !goal.check.trim()) {
      this.#context.root.querySelector<HTMLElement>('.code-goal [name=check]')?.focus();
      return this.#context.notice('Give the command that has to pass.', undefined, 'info');
    }
    const { agent, turn } = this.#model();
    const files = await this.#context.files.ready(this.box);
    await this.#send({
      project: project.id,
      ...(chat ? { chat: chat.id } : this.#state?.cloud ? { where: this.#where } : {}),
      ...(this.#forTask.has(this.#key) ? { task: this.#forTask.get(this.#key) } : {}),
      text,
      ...(files.length ? { files: files.map(({ id, name, size }) => ({ id, name, size })) } : {}),
      ...turn,
      agent: agent.id,
      agentName: agent.name,
      instructions: agent.instructions,
      ...(goal.on
        ? { check: goal.check, done: goal.done, rounds: goal.rounds, minutes: goal.minutes }
        : {}),
    });
  }
}

/** A menu gets a new number each time it is drawn, which is no change. */
const unnumbered = (html: string) => html.replace(/jx-menu-\d+/g, 'jx-menu');

const taskText = (task: { title: string; details: string }) =>
  task.details ? `${task.title}\n\n${task.details}` : task.title;

const isField = (element: unknown): element is HTMLTextAreaElement | HTMLInputElement =>
  element instanceof HTMLTextAreaElement ||
  (element instanceof HTMLInputElement && element.type === 'text');

function selectorOf(element: HTMLElement): string {
  if (element.id) return '#' + CSS.escape(element.id);
  const { action, id } = element.dataset;
  if (action) return `[data-action="${CSS.escape(action)}"][data-id="${CSS.escape(id ?? '')}"]`;
  const name = element.getAttribute('name');
  return name ? `[name="${CSS.escape(name)}"]` : element.tagName.toLowerCase();
}

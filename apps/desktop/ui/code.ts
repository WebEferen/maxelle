import {
  addProject,
  addProjectRoom,
  chatChoices,
  createRoom,
  firstTemplates,
  keepTemplate,
  linkProject,
  matchingChats,
  newId,
  projectOfRoom,
  projectTarget,
  removeProject,
  renameProject,
  signProject,
  type ChatMention,
  type Message,
  type Project,
  type ProjectFacts,
  type Workspace,
} from '@maxelle/core';
import type {
  CodeSetup,
  ProjectBoard,
  ProjectItem,
  ProjectPlace,
  RepoChoice,
} from '../../../packages/code/github-types.js';
import { codeAddFolder, codeStep } from '@maxelle/desktop-platform';
import type { ProjectPhone } from './project-phone.js';
import type { WorkflowDesk } from './workflows.js';
import { ItemDesk, type Helper } from './project-item.js';
import { journal, templateForm, templateList } from './views/project-item.js';
import {
  codeView,
  folderForm,
  nameForm,
  removeDialog,
  repoList,
  tokenDialog,
  type CodeTab,
} from './views/code.js';

const pollMs = 2000;
/** A reply does not wait longer than this for GitHub. */
const factsMs = 8000;
export const firstTitle = 'New conversation';

interface Host {
  state(): Workspace;
  commit(change: (state: Workspace) => Workspace): Promise<unknown>;
  /** Draws the page again when it is the one being looked at. */
  render(): void;
  /** The same for what nobody clicked. It waits for an open menu, which a redraw would close. */
  refreshed(): void;
  open(page: 'code'): void;
  openRoom(roomId: string): void;
  /** Gets the conversation its copy while it opens. */
  prepare(project: Project, roomId: string): unknown;
  draft(roomId: string, text: string, named: ChatMention[]): void;
  helper(roomId: string): Helper;
  /** Conversations where an agent is at work now. */
  busy(roomIds: readonly string[]): string[];
  stop(roomId: string): void;
  modal(title: string, body: string): void;
  close(): void;
  notice(text: string): void;
  link(url: string): unknown;
  fail(error: unknown): void;
  allowed(): boolean;
  shown(): boolean;
  /** Suggestions may have changed. */
  learned(): void;
  workflows: WorkflowDesk;
  phone: ProjectPhone;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Projects as this computer knows them: where they are, and what GitHub says about them. */
export class CodeDesk {
  setup: CodeSetup | undefined;
  /** The open project. Empty for the list of them. */
  project = '';
  tab: CodeTab = 'issues';
  /** The page that connects GitHub was asked for, or was passed over. */
  connecting = false;
  #later = false;
  /** A sign-in was started, and its code may still be on the way. */
  #awaiting = false;
  #places = new Map<string, ProjectPlace>();
  #boards = new Map<string, ProjectBoard>();
  #reading = new Map<string, Promise<ProjectBoard | undefined>>();
  #repos: RepoChoice[] | undefined;
  #working = '';
  #problem = '';
  #polling = false;
  readonly #host: Host;
  readonly #item: ItemDesk;
  constructor(host: Host) {
    this.#host = host;
    this.#item = new ItemDesk({
      commit: (change) => host.commit(change),
      render: () => host.render(),
      refreshed: () => host.refreshed(),
      modal: (title, body) => host.modal(title, body),
      close: () => host.close(),
      notice: (text) => host.notice(text),
      helper: (roomId) => host.helper(roomId),
      pass(roomId, text) {
        host.draft(roomId, text, []);
        host.openRoom(roomId);
      },
      changed: (projectId) => void this.board(projectId, true),
    });
  }

  #projects = (): readonly Project[] => this.#host.state().projects ?? [];
  #find(id: string): Project {
    const found = this.#projects().find((project) => project.id === id);
    if (!found) throw new Error('This project is not here any more.');
    return found;
  }

  view(): string {
    const state = this.#host.state();
    const open = this.#projects().find(({ id }) => id === this.project);
    const connect =
      this.connecting || (!this.#later && !this.#projects().length && !this.setup?.using);
    return codeView(state, {
      allowed: this.#host.allowed(),
      setup: this.setup,
      connect,
      project: open,
      places: this.#places,
      boards: this.#boards,
      tab: this.tab,
      working: this.#working,
      problem: this.#problem,
      busy: open ? this.#busy(open).length : 0,
      flows: open ? this.#host.workflows.section(open) : { asks: '', list: '' },
      phone: !!open && this.#host.phone.on(open.id),
      item: open && !connect ? this.#item.view(open) : '',
    });
  }

  #busy = ({ id, roomIds }: Project): string[] => [
    ...new Set([...this.#host.busy(roomIds), ...this.#host.workflows.busy(id)]),
  ];

  /** The page was opened, or what it shows may be old. */
  async look(): Promise<void> {
    if (!this.#host.allowed()) return;
    const [setup, { places }] = await Promise.all([
      codeStep<CodeSetup>('setup', {}),
      codeStep<{ places: ProjectPlace[] }>('places', {}),
    ]);
    this.setup = setup;
    this.#places = new Map(places.map((place) => [place.project, place]));
    await this.#link(places);
    this.#host.refreshed();
    void this.#poll();
    if (this.project) await Promise.all([this.board(this.project), this.#item.look()]);
  }

  /** A remote or main branch that changed in the folder. */
  async #link(places: readonly ProjectPlace[]): Promise<void> {
    const moved = places.filter(({ project, repo, branch }) =>
      this.#projects().some(
        (entry) =>
          entry.id === project &&
          ((repo && entry.repo !== repo) || (branch && entry.branch !== branch)),
      ),
    );
    if (moved.length)
      await this.#host.commit((state) =>
        moved.reduce((next, place) => linkProject(next, place.project, place), state),
      );
  }

  /** Follows an install or a sign-in to its end, and a board for as long as it is looked at. */
  async #poll(): Promise<void> {
    if (this.#polling) return;
    this.#polling = true;
    try {
      let rounds = 0;
      while (this.#host.shown()) {
        await new Promise((resolve) => setTimeout(resolve, pollMs));
        if (!this.#host.shown()) return;
        if (this.setup?.installing || this.setup?.login || this.#awaiting) {
          const before = JSON.stringify(this.setup);
          this.setup = await codeStep<CodeSetup>('setup', {});
          if (JSON.stringify(this.setup) !== before) this.#host.refreshed();
          if (this.setup.login || this.setup.using || this.setup.problem) this.#awaiting = false;
        } else if (this.project && ++rounds % 30 === 0) await this.board(this.project);
      }
    } catch (error) {
      console.warn('Code:', message(error));
    } finally {
      this.#polling = false;
    }
  }

  board(id: string, fresh = false): Promise<ProjectBoard | undefined> {
    const project = this.#projects().find((entry) => entry.id === id);
    if (!project?.repo || !this.#host.allowed()) return Promise.resolve(undefined);
    let reading = this.#reading.get(id);
    if (!reading) {
      reading = codeStep<ProjectBoard>('board', { project: id, repo: project.repo, fresh })
        .catch(
          (error): ProjectBoard => ({
            ...(this.#boards.get(id) ?? {
              issues: [],
              pulls: [],
              runs: [],
              more: { issues: false, pulls: false },
              at: '',
            }),
            problem: message(error),
          }),
        )
        .then((board) => {
          const changed = JSON.stringify(board) !== JSON.stringify(this.#boards.get(id));
          this.#boards.set(id, board);
          if (changed && this.project === id) this.#host.refreshed();
          if (changed) this.#host.learned();
          return board;
        })
        .finally(() => this.#reading.delete(id));
      this.#reading.set(id, reading);
    }
    return reading;
  }

  /** One thing at a time that takes a while. What failed stays on the page until the next try. */
  async #work<T>(label: string, work: () => Promise<T>): Promise<T | undefined> {
    if (this.#working) return undefined;
    this.#working = label;
    this.#problem = '';
    this.#host.render();
    try {
      return await work();
    } catch (error) {
      this.#problem = message(error);
      return undefined;
    } finally {
      this.#working = '';
      this.#host.render();
    }
  }

  async #keep(place: ProjectPlace, name: string): Promise<void> {
    const { project: id, repo, branch } = place;
    try {
      await this.#host.commit((state) => addProject(state, { id, name, repo, branch }));
    } catch (error) {
      await codeStep('forget', { project: id }).catch(() => {});
      throw error;
    }
    this.#places.set(id, place);
    this.open(id);
  }

  open(id: string): void {
    this.#item.leave();
    this.project = id;
    this.connecting = false;
    this.#problem = '';
    this.#host.open('code');
  }

  async #located(place: ProjectPlace | null): Promise<void> {
    if (!place) return;
    if (this.#projects().some(({ id }) => id === place.project)) {
      this.#places.set(place.project, place);
      await this.#link([place]);
      return;
    }
    await this.#keep(place, place.path.split(/[/\\]/).filter(Boolean).at(-1) ?? 'Project');
  }

  async #folder(id: string): Promise<void> {
    try {
      await this.#located(await codeAddFolder(id));
    } catch (error) {
      if (!message(error).includes('Type the path')) throw error;
      this.#host.modal('Attach a folder', folderForm(id));
    }
  }

  async action(action: string, id: string): Promise<unknown> {
    const host = this.#host;
    if (action === 'project-open') return this.open(id);
    if (action === 'project-item') return this.openItem(id);
    if (action.startsWith('item-')) return this.#item.action(action, id, this.#find(this.project));
    if (action === 'project-all') {
      this.#item.leave();
      this.project = '';
      this.connecting = false;
      this.#later = true;
      return host.open('code');
    }
    if (action === 'project-tab') {
      this.tab = id as CodeTab;
      return host.render();
    }
    if (action === 'project-refresh') {
      await this.board(id, true);
      void host.workflows.check();
      return host.render();
    }
    if (action.startsWith('project-phone')) return host.phone.action(action, id);
    if (action === 'project-chat') return this.chat(id);
    if (action === 'project-stop') {
      const rooms = this.#busy(this.#find(id));
      await host.workflows.stop(id);
      rooms.forEach((roomId) => host.stop(roomId));
      return host.render();
    }
    if (action === 'project-journal') return host.modal('Journal', journal(this.#find(id)));
    if (action === 'project-templates')
      return host.modal('Reply templates', templateList(this.#find(id)));
    if (action === 'project-sign' || action === 'project-unsign') {
      await host.commit((state) => signProject(state, id, action === 'project-sign'));
      return host.render();
    }
    if (action === 'project-template' || action === 'project-template-drop') {
      const [projectId = '', templateId = ''] = id.split(':');
      const { templates = firstTemplates } = this.#find(projectId);
      const found = templates.find((one) => one.id === templateId);
      if (action === 'project-template')
        return host.modal(
          found ? 'Change the template' : 'New template',
          templateForm(projectId, found),
        );
      await host.commit((state) =>
        keepTemplate(state, projectId, { id: templateId, name: '', text: '' }),
      );
      host.modal('Reply templates', templateList(this.#find(projectId)));
      return host.render();
    }
    if (action === 'project-github') return this.#github(id);
    if (action === 'project-rename')
      return host.modal('Rename the project', nameForm(this.#find(id)));
    if (action === 'project-remove')
      return host.modal('Remove this project?', removeDialog(this.#find(id)));
    if (action === 'project-remove-yes') {
      await codeStep('forget', { project: id }).catch(() => {});
      await host.commit((state) => removeProject(state, id));
      this.#places.delete(id);
      this.#boards.delete(id);
      this.project = '';
      host.close();
      return host.render();
    }
    if (action === 'project-folder')
      return this.#work('Connecting the folder', () => this.#folder(id || newId()));
    if (action === 'project-copy') {
      const { repo } = this.#find(id);
      return this.#work(`Copying ${repo}`, async () =>
        this.#located(await codeStep<ProjectPlace>('clone', { project: id, repo })),
      );
    }
    if (action === 'project-new') return host.modal('New project', nameForm());
    if (action === 'project-pick') {
      if (!this.setup?.using) {
        this.connecting = true;
        return host.render();
      }
      host.modal('Attach from GitHub', repoList(undefined, this.#projects()));
      this.#repos = (await codeStep<{ repos: RepoChoice[] }>('repos', {})).repos;
      return host.modal('Attach from GitHub', repoList(this.#repos, this.#projects()));
    }
    if (action === 'project-clone') {
      host.close();
      return this.#work(`Copying ${id}`, async () =>
        this.#keep(
          await codeStep<ProjectPlace>('clone', { project: newId(), repo: id }),
          id.split('/')[1] ?? id,
        ),
      );
    }
    return this.#connect(action);
  }

  async #connect(action: string): Promise<unknown> {
    const host = this.#host;
    if (action === 'code-connect') this.connecting = true;
    else if (action === 'code-later') {
      this.#later = true;
      this.connecting = false;
    } else if (action === 'code-check') this.setup = await codeStep<CodeSetup>('setup', {});
    else if (action === 'code-install') this.setup = await codeStep<CodeSetup>('install', {});
    else if (action === 'code-login') {
      this.setup = await codeStep<CodeSetup>('login', {});
      this.#awaiting = !this.setup.login && !this.setup.problem;
    } else if (action === 'code-cancel') this.setup = await codeStep<CodeSetup>('cancel', {});
    else if (action === 'code-token') return host.modal('Use a token', tokenDialog());
    else if (action === 'code-token-remove')
      this.setup = await codeStep<CodeSetup>('token-remove', {});
    else if (action === 'code-page')
      return host.link(this.setup?.login?.url ?? 'https://cli.github.com');
    else if (action === 'code-token-page') return host.link(tokenPage);
    else if (action === 'code-git-page') return host.link('https://git-scm.com/downloads');
    host.render();
    void this.#poll();
    return undefined;
  }

  /** `id` is a project, or `project.number` with the kind in front. */
  #github(id: string): unknown {
    const [kind, target = ''] = id.split(':');
    const { project, number } = projectTarget(target);
    const { repo } = this.#find(project);
    if (!repo) return undefined;
    const page = { issue: 'issues/', pull: 'pull/', run: 'actions/runs/' }[kind ?? ''] ?? '';
    return this.#host.link(`https://github.com/${repo}${page ? `/${page}${number}` : ''}`);
  }

  /** `kind:project.number`, from a list, a card or a name in a message. */
  async openItem(id: string): Promise<unknown> {
    const [kind, target = ''] = id.split(':');
    const { project: projectId, number } = projectTarget(target);
    const project = this.#find(projectId);
    if (!number || (kind !== 'issue' && kind !== 'pull')) return undefined;
    // Without GitHub here its own page explains what to do.
    if (!this.#host.allowed() || (this.setup && !this.setup.using)) return this.#github(id);
    const board = this.#boards.get(projectId);
    const title = (kind === 'pull' ? board?.pulls : board?.issues)?.find(
      (entry) => entry.number === number,
    )?.title;
    this.project = projectId;
    this.connecting = false;
    this.#problem = '';
    const here = this.#host.shown();
    const reading = this.#item.open(project, kind, number, title);
    // Opening the page looks at the whole computer again, and a later redraw closes menus.
    if (!here) this.#host.open('code');
    else {
      window.scrollTo(0, 0);
      document.querySelector<HTMLElement>('#main-content')?.focus({ preventScroll: true });
    }
    return reading;
  }

  /** A new conversation of the project, about one issue or pull request when it is given. */
  async chat(id: string): Promise<void> {
    const [kind, target = id] = id.includes(':') ? id.split(':') : ['', id];
    const { project: projectId, number } = projectTarget(target);
    const project = this.#find(projectId);
    const board = this.#boards.get(projectId);
    const item = (kind === 'pull' ? board?.pulls : board?.issues)?.find(
      (entry) => entry.number === number,
    );
    const roomId = newId();
    await this.#host.commit((state) =>
      addProjectRoom(
        createRoom(state, {
          id: roomId,
          title: item ? `#${item.number} ${item.title}`.slice(0, 80) : firstTitle,
          agentIds: ['maxelle'],
        }),
        projectId,
        roomId,
      ),
    );
    if (item && (kind === 'issue' || kind === 'pull')) {
      const title = `${this.#title(project)} #${item.number}`;
      this.#host.draft(roomId, `&${title} `, [{ kind, id: target, title }]);
    }
    // Without a folder here the conversation can still read what is on GitHub.
    if (this.#places.get(projectId)?.there ?? (await this.#there(projectId)))
      this.#host.prepare(project, roomId);
    this.#host.openRoom(roomId);
  }
  async #there(id: string): Promise<boolean> {
    const { places } = await codeStep<{ places: ProjectPlace[] }>('places', {});
    this.#places = new Map(places.map((place) => [place.project, place]));
    return !!this.#places.get(id)?.there;
  }

  async submit(form: HTMLFormElement): Promise<void> {
    const host = this.#host;
    const data = new FormData(form);
    const value = (name: string) => String(data.get(name) ?? '').trim();
    const id = form.dataset.id ?? '';
    if (form.id === 'project-token') {
      const typed = value('token');
      form.reset();
      this.setup = await codeStep<CodeSetup>('token', { value: typed });
      this.connecting = false;
      host.close();
      host.render();
      return host.notice('GitHub is connected.');
    }
    if (['project-remark', 'project-reply', 'project-merge', 'project-close'].includes(form.id))
      return this.#item.submit(form, this.#find(this.project));
    if (form.id === 'project-template') {
      await host.commit((state) =>
        keepTemplate(state, id, {
          id: form.dataset.template || newId(),
          name: value('name'),
          text: value('text'),
        }),
      );
      host.modal('Reply templates', templateList(this.#find(id)));
      return host.render();
    }
    if (form.id === 'project-path') {
      const place = await codeStep<ProjectPlace>('folder', { project: id, path: value('path') });
      host.close();
      await this.#located(place);
      return host.render();
    }
    const name = value('name');
    if (id) await host.commit((state) => renameProject(state, id, name));
    host.close();
    if (!id)
      await this.#work('Making the project', async () =>
        this.#keep(await codeStep<ProjectPlace>('create', { project: newId(), name }), name),
      );
    host.render();
  }

  /** The name "&" uses for a project, which has a number when two are called the same. */
  #title = (project: Project): string =>
    chatChoices(this.#host.state()).find(({ kind, id }) => kind === 'project' && id === project.id)
      ?.title ?? project.name;

  /** Issues and pull requests that "&" offers, out of what was read. Asks for the rest. */
  offers(query: string): (ChatMention & { about: string })[] {
    return this.#projects().flatMap((project) => {
      const board = this.#boards.get(project.id);
      if (!board) {
        void this.board(project.id);
        return [];
      }
      const name = this.#title(project);
      const at = board.at;
      const choices = (['pull', 'issue'] as const).flatMap((kind) =>
        (kind === 'pull' ? board.pulls : board.issues).map(({ number, title }) => ({
          kind,
          id: `${project.id}.${number}`,
          title: `${name} #${number} ${title}`,
          size: 1,
          at,
          about: title,
          short: `${name} #${number}`,
        })),
      );
      const found = new Set(matchingChats(choices, query));
      return choices
        .filter((choice) => found.has(choice))
        .map(({ kind, id, about, short }) => ({ kind, id, title: short, about }));
    });
  }

  /** What a reply is told: the project of the conversation and everything the message names. */
  async facts(roomId: string, turn: Message | undefined): Promise<ProjectFacts[]> {
    if (!this.#host.allowed()) return [];
    const wanted = new Map<string, Set<number>>();
    const own = projectOfRoom(this.#host.state(), roomId);
    if (own) wanted.set(own.id, new Set());
    for (const { kind, id } of turn?.mentions ?? []) {
      if (kind !== 'project' && kind !== 'issue' && kind !== 'pull') continue;
      const { project, number } = kind === 'project' ? { project: id } : projectTarget(id);
      const numbers = wanted.get(project) ?? new Set();
      if (number) numbers.add(number);
      wanted.set(project, numbers);
    }
    const soon = <T>(work: Promise<T | undefined>): Promise<T | undefined> =>
      Promise.race([
        work.catch(() => undefined),
        new Promise<undefined>((resolve) => setTimeout(resolve, factsMs)),
      ]);
    return Promise.all(
      [...wanted].flatMap(([id, numbers]) => {
        const project = this.#projects().find((entry) => entry.id === id);
        if (!project) return [];
        const { repo } = project;
        const items = repo
          ? [...numbers].map((number) => soon(codeStep<ProjectItem>('item', { repo, number })))
          : [];
        return [
          Promise.all([soon(this.board(id)), ...items]).then(
            ([board, ...read]): ProjectFacts => ({
              project,
              ...(board?.at ? { board } : {}),
              items: read.filter((item) => item !== undefined),
            }),
          ),
        ];
      }),
    );
  }
}

/** GitHub fills its form from this address. */
export const tokenPage =
  'https://github.com/settings/personal-access-tokens/new?name=Maxelle&description=Code+in+Maxelle&expires_in=90&contents=write&issues=write&pull_requests=write&actions=write&statuses=read';

import {
  allBlocks,
  dropProjectAsk,
  modelFor,
  projectAsksFor,
  projectOfRoom,
  shareOf,
  shareProject,
  unshareProject,
  type Device,
  type Workspace,
} from '@maxelle/core';
import type { ProjectBoard } from '../../../packages/code/github-types.js';
import { phoneDialog } from './views/code.js';

const store = 'maxelle.code-phone';
const blank: ProjectBoard = {
  issues: [],
  pulls: [],
  runs: [],
  more: { issues: false, pulls: false },
  at: '',
};

interface Given {
  providers: string[];
  /** When it was turned on. The computer where that was last does the work. */
  at: string;
}
interface Host {
  state(): Workspace;
  /** Writes without the steps that follow a change by the person. */
  commit(change: (state: Workspace) => Workspace): Promise<unknown>;
  device(): Device | undefined;
  allowed(): boolean;
  board(projectId: string): Promise<ProjectBoard | undefined>;
  /** Makes the copy of a conversation, and throws when it cannot. */
  prepare(projectId: string, roomId: string): Promise<void>;
  /** Lets a provider read that copy. */
  allow(roomId: string, provider: string): Promise<void>;
  onClaudePlan(): Promise<boolean>;
  /** Starts a workflow on one of its events. */
  start(workflowId: string, event: string): Promise<void>;
  receiver(provider: string): string;
  modal(title: string, body: string): void;
  close(): void;
  render(): void;
  notice(text: string, kind?: 'info' | 'error'): void;
}

/**
 * Work that phones may start in projects. The yes is kept on this computer only, with the providers
 * it was given for, so nothing that comes with a sync can turn it on or widen it.
 */
export class ProjectPhone {
  #given: Map<string, Given>;
  readonly #host: Host;
  constructor(host: Host) {
    this.#host = host;
    this.#given = read();
  }

  on = (projectId: string): boolean => this.#given.has(projectId);
  #keep(projectId: string, providers?: string[]): void {
    if (providers) this.#given.set(projectId, { providers, at: new Date().toISOString() });
    else this.#given.delete(projectId);
    localStorage.setItem(store, JSON.stringify(Object.fromEntries(this.#given)));
  }

  /** Everybody the agents of this person answer through now, and who of them gets the code. */
  #providers(): string[] {
    const state = this.#host.state();
    return [...new Set(state.agents.map(({ id }) => modelFor(state, id).provider))].filter(
      (provider) => provider !== 'ollama',
    );
  }

  async action(action: string, id: string): Promise<void> {
    const host = this.#host;
    if (action === 'project-phone') {
      if (!host.device()) throw new Error('Turn on syncing in Settings first.');
      return host.modal(
        'Work from your phone',
        phoneDialog(
          id,
          this.#providers().map((provider) => host.receiver(provider)),
        ),
      );
    }
    if (action === 'project-phone-yes') {
      this.#keep(id, this.#providers());
      host.close();
      await this.share();
    } else {
      this.#keep(id);
      await host.commit((state) => unshareProject(state, id));
    }
    host.render();
  }

  /** Keeps the copy for the phone as it is on GitHub. */
  async share(): Promise<void> {
    const host = this.#host;
    const device = host.device();
    // The plan is not known yet right after a start, so what is shared stays as it is.
    if (!device || !host.allowed()) return;
    for (const [projectId, { at }] of [...this.#given]) {
      const project = host.state().projects?.find(({ id }) => id === projectId);
      if (!project) {
        this.#keep(projectId);
        continue;
      }
      const shared = shareOf(host.state(), projectId);
      // Turned on at another computer later.
      if (shared && shared.device.id !== device.id && shared.at > at) {
        this.#keep(projectId);
        continue;
      }
      const board = project.repo ? await host.board(projectId) : blank;
      // The last good copy is better than an empty one.
      if (project.repo && !board?.at && shared) continue;
      await host.commit((state) => shareProject(state, projectId, device, board ?? blank));
    }
  }

  /** Whether this computer answers a question from a phone in this conversation. */
  holds(roomId: string): boolean {
    const project = projectOfRoom(this.#host.state(), roomId);
    return !project || (this.#host.allowed() && this.on(project.id));
  }

  /** A question from a phone reaches files only in a project where that was turned on here. */
  opens(roomId: string): boolean {
    return !!projectOfRoom(this.#host.state(), roomId) && this.holds(roomId);
  }

  /** Before an agent works on what a phone asked for in a project. */
  async ready(roomId: string, agentIds: readonly string[]): Promise<void> {
    const host = this.#host;
    const project = projectOfRoom(host.state(), roomId);
    if (!project) return;
    for (const agentId of agentIds) await this.#mayUse(project.id, agentId);
    await host.prepare(project.id, roomId);
    for (const agentId of agentIds) {
      const { provider } = modelFor(host.state(), agentId);
      if (provider !== 'ollama') await host.allow(roomId, provider);
    }
  }
  async #mayUse(projectId: string, agentId: string): Promise<void> {
    const host = this.#host;
    const { provider } = modelFor(host.state(), agentId);
    if (provider === 'claude-sdk' && (await host.onClaudePlan()))
      throw new Error(
        'Your Claude plan answers only at the computer. Choose another model for this agent to ask from the phone.',
      );
    if (provider !== 'ollama' && !this.#given.get(projectId)?.providers.includes(provider))
      throw new Error(
        `${host.receiver(provider)} may not read this project from your phone yet. Turn work from your phone off and on again on the computer.`,
      );
  }

  /** Starts what was tapped on a phone. It is taken away first, so it can never start twice. */
  async begin(): Promise<void> {
    const host = this.#host;
    const device = host.device();
    if (!device || !host.allowed() || !host.state().projectAsks?.length) return;
    const { due, stale } = projectAsksFor(host.state(), device.id);
    for (const { id } of stale) await host.commit((state) => dropProjectAsk(state, id));
    for (const { id, projectId, workflowId, event } of due) {
      await host.commit((state) => dropProjectAsk(state, id));
      const item = host.state().workflows?.find((entry) => entry.id === workflowId);
      if (!item || item.projectId !== projectId || !this.on(projectId)) continue;
      try {
        for (const block of allBlocks(item.flow))
          if ('agentId' in block) await this.#mayUse(projectId, block.agentId);
        await host.start(workflowId, event);
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error);
        host.notice(`${item.title} was not started from your phone. ${text}`, 'error');
      }
    }
  }
}

function read(): Map<string, Given> {
  try {
    const value = JSON.parse(localStorage.getItem(store) ?? '{}') as Record<string, Given>;
    return new Map(
      Object.entries(value).filter(
        ([, given]) => Array.isArray(given?.providers) && typeof given.at === 'string',
      ),
    );
  } catch {
    return new Map();
  }
}

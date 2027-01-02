import {
  addMessage,
  addWorkflow,
  agentNote,
  allBlocks,
  answerRun,
  beginWorkflow,
  dropLostRuns,
  dueEvents,
  eventText,
  logProject,
  newId,
  removeWorkflow,
  runFlow,
  runsHere,
  runText,
  settleRun,
  startWorkflow,
  stopWorkflow,
  workflowExamples,
  workflowOfRoom,
  type Block,
  type Device,
  type FlowEffects,
  type Project,
  type RunReport,
  type Workflow,
  type WorkflowEvent,
  type WorkflowPreset,
  type WorkflowRun,
  type Workspace,
} from '@maxelle/core';
import { codeStep } from '@maxelle/desktop-platform';
import type {
  ProjectBoard,
  ProjectItem,
  ProjectPullView,
  PullReading,
} from '../../../packages/code/github-types.js';
import type { FlowServices } from './flow-services.js';
import type { Helper } from './project-item.js';
import {
  agreeDialog,
  askCard,
  dropDialog,
  presetDialog,
  splitKey,
  tryDialog,
  workflowSection,
} from './views/workflows.js';

/** So that one long piece of work does not keep short ones waiting, and ten do not run at once. */
const atOnce = 3;

interface Host {
  state(): Workspace;
  commit(change: (state: Workspace) => Workspace): Promise<unknown>;
  /** Draws again where a workflow can be seen. */
  render(): void;
  device(): Device | undefined;
  allowed(): boolean;
  board(projectId: string, fresh?: boolean): Promise<ProjectBoard | undefined>;
  services: FlowServices;
  /** What blocks do in any automation, without an agent or a proposal. */
  effects(
    id: string,
    title: string,
    agentId: string,
    roomId: string,
  ): Omit<FlowEffects, 'agent' | 'propose'>;
  /** The card of a change in a connected service. */
  propose(roomId: string, change: Parameters<FlowEffects['propose']>[0]): Promise<void>;
  /** One answer of an agent that has no tools at all. */
  say(agentId: string, prompt: string): Promise<string>;
  /** An agent works on the files of the project in this conversation. */
  work(
    project: Project,
    roomId: string,
    agentId: string,
    prompt: string,
    tokens: number,
  ): Promise<string>;
  /** The agent, and what answers for it. */
  helper(agentId: string): Helper;
  /** The editor shows this workflow. */
  open(id: string): void;
  /** Back to the project. */
  back(projectId: string): void;
  started(id: string): void;
  modal(title: string, body: string): void;
  close(): void;
  notice(text: string, roomId?: string, kind?: 'info' | 'error' | 'done'): void;
  /** A notification of the system, for a question that waits. */
  ring(title: string, body: string, roomId: string): void;
  fail(error: unknown): void;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const blockId = () =>
  'b' +
  newId()
    .replace(/[^a-z0-9]/g, '')
    .slice(-10);

/** Workflows of projects: what starts them, what they do and what they ask. */
export class WorkflowDesk {
  #going = new Set<string>();
  #answering = new Set<string>();
  #checking = false;
  /** What goes on once the person agreed to show the code. */
  #agreed: { key: string; providers: string[]; go: () => Promise<unknown> } | undefined;
  readonly #host: Host;
  constructor(host: Host) {
    this.#host = host;
  }

  #find(id: string): Workflow {
    const found = this.#host.state().workflows?.find((item) => item.id === id);
    if (!found) throw new Error('This workflow is not here any more.');
    return found;
  }
  #project(id: string): Project {
    const found = this.#host.state().projects?.find((item) => item.id === id);
    if (!found) throw new Error('This project is not here any more.');
    return found;
  }

  section = (project: Project): { asks: string; list: string } =>
    workflowSection(this.#host.state(), project, {
      device: this.#host.device()?.id,
      busy: this.#answering,
    });
  /** The question of the run this conversation belongs to. */
  card(roomId: string): string {
    const state = this.#host.state();
    const found = workflowOfRoom(state, roomId);
    if (!found) return '';
    const { workflow, run } = found;
    return askCard(
      workflow,
      run,
      state.projects?.find(({ id }) => id === workflow.projectId),
      { device: this.#host.device()?.id, busy: this.#answering.has(run.id) },
    );
  }
  running = (id: string): boolean =>
    !!this.#host
      .state()
      .workflows?.find((item) => item.id === id)
      ?.runs.some((run) => this.#going.has(run.id));
  /** Conversations of this project in which a workflow is at work now. */
  busy = (projectId: string): string[] =>
    (this.#host.state().workflows ?? [])
      .filter((item) => item.projectId === projectId)
      .flatMap(({ runs }) => runs.filter(({ id }) => this.#going.has(id)))
      .map(({ roomId }) => roomId);

  /** No block begins after this. What an agent is doing now is stopped in its conversation. */
  async stop(projectId: string): Promise<void> {
    const rooms = new Set(this.busy(projectId));
    if (rooms.size)
      await this.#host.commit((state) =>
        (state.workflows ?? []).reduce(
          (next, item) =>
            item.runs
              .filter(({ roomId }) => rooms.has(roomId))
              .reduce((all, run) => answerRun(all, item.id, run.id, false), next),
          state,
        ),
      );
  }

  /** Looks for what should start one. */
  async check(): Promise<void> {
    const host = this.#host;
    if (this.#checking || !host.allowed()) return;
    this.#checking = true;
    try {
      const device = host.device();
      if (dropLostRuns(host.state(), device?.id, this.#going) !== host.state())
        await host.commit((state) => dropLostRuns(state, device?.id, this.#going));
      const due = (host.state().workflows ?? []).filter(
        (item) => item.enabled && runsHere(item, device?.id),
      );
      for (const projectId of new Set(due.map((item) => item.projectId))) {
        const board = await host.board(projectId);
        // An old list would only repeat what was seen, and a failed one says nothing.
        if (!board?.at || board.problem) continue;
        for (const { id } of due.filter((item) => item.projectId === projectId)) {
          const { branch } = this.#project(projectId);
          for (const event of dueEvents(this.#find(id), board, branch)) {
            if (this.#going.size >= atOnce) return;
            void this.#begin(id, event, false).catch((error) => host.fail(error));
            await new Promise((resolve) => setTimeout(resolve));
          }
        }
      }
    } catch (error) {
      console.warn('Workflows:', message(error));
    } finally {
      this.#checking = false;
    }
  }

  async #begin(id: string, event: WorkflowEvent, byHand: boolean): Promise<void> {
    const host = this.#host;
    const runId = newId();
    const roomId = newId();
    this.#going.add(runId);
    try {
      await host.commit((state) =>
        beginWorkflow(state, id, { event, runId, roomId, byHand, device: host.device() }),
      );
      // Somebody claimed it first.
      if (!this.#run(id, runId)) return;
      host.started(id);
      await this.#go(id, runId);
    } finally {
      this.#going.delete(runId);
      host.render();
    }
  }
  #run = (id: string, runId: string): WorkflowRun | undefined =>
    this.#host
      .state()
      .workflows?.find((item) => item.id === id)
      ?.runs.find((run) => run.id === runId);

  async #text(project: Project, { kind, number, title }: WorkflowEvent): Promise<string> {
    if (kind === 'run')
      return `The GitHub Actions run "${title}" (${number}) failed on the branch ${project.branch}.`;
    if (!kind || !project.repo) return 'The person started it.';
    const item = await codeStep<ProjectItem>('item', { repo: project.repo, number });
    return JSON.stringify(item);
  }

  /** Runs the blocks until they end or ask. */
  async #go(
    id: string,
    runId: string,
    resume?: { after: string; results: Readonly<Record<string, string>> },
  ): Promise<void> {
    const host = this.#host;
    const { projectId, title, flow, on, tokens = 0 } = this.#find(id);
    const project = this.#project(projectId);
    const { event, roomId } = this.#run(id, runId)!;
    const agentId = host.state().rooms.find((room) => room.id === roomId)?.agentIds[0] ?? 'maxelle';
    let report: RunReport;
    const alive = () => {
      if (this.#run(id, runId)?.state !== 'running') throw new Error('You stopped it.');
    };
    const wrote = (by: string, text: string) =>
      host.commit((state) => addMessage(state, roomId, { role: 'assistant', agentId: by, text }));
    host.render();
    try {
      const services = allBlocks(flow).some(({ type }) => type === 'read' || type === 'change');
      if (services) await host.services.load(true).catch(() => {});
      const { state } = host;
      const names = { agents: state().agents, services: host.services.list };
      const effects = host.effects(id, title, agentId, roomId);
      report = await runFlow(
        flow,
        {
          agents: new Set(state().agents.map((agent) => agent.id)),
          services: host.services.list,
          on,
        },
        names,
        {
          ...effects,
          step: (block, now, result) => {
            if (now === 'running') alive();
            effects.step(block, now, result);
          },
          // Strangers wrote what it reads, so it gets no tool of any kind.
          agent: async (block, prompt) => {
            const text = await host.say(block.agentId, prompt);
            alive();
            await wrote(block.agentId, text);
            return text;
          },
          propose: (change) => host.propose(roomId, change),
          session: async (block, prompt) => {
            await this.#mayRead(id, block.agentId);
            return host.work(project, roomId, block.agentId, prompt, tokens * 1000);
          },
          review: async (block) => {
            await this.#mayRead(id, block.agentId);
            const text = await this.#review(project, event.number, block.agentId);
            alive();
            await wrote(block.agentId, text);
            return text;
          },
        },
        {
          title: eventText(event),
          text: await this.#text(project, event),
        },
        resume,
      );
    } catch (error) {
      report = { state: 'failed', lines: [] };
      if (this.#run(id, runId)?.state === 'running')
        await host.commit((state) =>
          settleRun(state, id, runId, { state: 'failed', note: message(error) }),
        );
      return this.#tell(id, runId, title);
    }
    const last = report.lines.at(-1);
    await host.commit((state) => {
      const settled = settleRun(state, id, runId, {
        ...report,
        note: report.state === 'failed' ? (last?.note ?? '') : '',
      });
      return addMessage(settled, roomId, {
        role: 'assistant',
        agentId,
        text: runText(report),
      });
    });
    this.#tell(id, runId, title);
  }

  #tell(id: string, runId: string, title: string): void {
    const host = this.#host;
    const run = this.#run(id, runId);
    if (!run || run.state === 'stopped') return;
    const about = `${title}: ${eventText(run.event)}`;
    if (run.state === 'waiting') {
      host.notice(`${about} waits for you.`, run.roomId, 'info');
      host.ring(title, `${eventText(run.event)} waits for you.`, run.roomId);
    } else if (run.state === 'failed')
      host.notice(`${about} did not finish. ${run.note}`, run.roomId, 'error');
    else host.notice(`${about} is done.`, run.roomId);
  }

  /** A model that changed since the person agreed must not get the code by itself. */
  async #mayRead(id: string, agentId: string): Promise<void> {
    const { by, where, provider } = this.#host.helper(agentId);
    if (provider !== 'ollama' && !this.#find(id).providers.includes(provider))
      throw new Error(
        `${by} now answers through ${where}, which you did not allow to read this project. Run the workflow yourself once to allow it.`,
      );
  }

  async #review(project: Project, number: number, agentId: string): Promise<string> {
    const { by, provider, model, effort } = this.#host.helper(agentId);
    const { repo } = project;
    const { head } = await codeStep<ProjectPullView>('pull', { repo, number });
    const { summary, findings, unread } = await codeStep<PullReading>('pull-read', {
      repo,
      number,
      head,
      by,
      provider,
      model,
      ...(effort ? { effort } : {}),
    });
    return [
      summary,
      findings
        .map(({ path, line, text }) => `- \`${path}${line ? ':' + line : ''}\`: ${text}`)
        .join('\n'),
      unread ? `${unread} ${unread === 1 ? 'file' : 'files'} could not be shown.` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  /** Asks before the code goes to a provider it did not go to yet, and then goes on. */
  async #ask(id: string, title: string, go: () => Promise<unknown>): Promise<unknown> {
    const item = this.#find(id);
    const asked = new Map(
      allBlocks(item.flow)
        .filter(
          (block): block is Block & { type: 'session' | 'review' } =>
            block.type === 'session' || block.type === 'review',
        )
        .map(({ agentId }) => this.#host.helper(agentId))
        .filter(({ provider }) => provider !== 'ollama' && !item.providers.includes(provider))
        .map(({ provider, where }) => [provider, where]),
    );
    if (!asked.size) return go();
    this.#agreed = { key: id, providers: [...asked.keys()], go };
    return this.#host.modal(title, agreeDialog([...asked.values()], id));
  }

  async turn(id: string, on: boolean): Promise<unknown> {
    const host = this.#host;
    if (!on) {
      await host.commit((state) => stopWorkflow(state, id));
      return host.render();
    }
    const start = async () => {
      const { projectId } = this.#find(id);
      const { branch } = this.#project(projectId);
      const board = await host.board(projectId, true);
      if (!board?.at || board.problem)
        throw new Error(board?.problem ?? 'GitHub could not be read, so it was not turned on.');
      await host.commit((state) =>
        startWorkflow(state, id, {
          board,
          branch,
          device: host.device(),
          providers: this.#take(id),
        }),
      );
      host.render();
    };
    return this.#ask(id, 'Turn on the workflow?', start);
  }
  #take(id: string): string[] {
    const agreed = this.#agreed;
    this.#agreed = undefined;
    return agreed?.key === id ? agreed.providers : [];
  }

  /** Runs it now, on something the person picks. */
  async run(id: string): Promise<unknown> {
    const host = this.#host;
    const item = this.#find(id);
    if (item.on === 'hand')
      return this.#byHand(id, { key: 'hand', kind: '', number: 0, title: '' });
    host.modal('Run it on', '<p class="empty" role="status">Asking GitHub…</p>');
    const board = await host.board(item.projectId, true);
    if (!board?.at) throw new Error(board?.problem ?? 'GitHub could not be read.');
    const events = workflowExamples(item, board, this.#project(item.projectId).branch);
    return host.modal('Run it on', tryDialog(id, events));
  }
  #byHand = (id: string, event: WorkflowEvent): Promise<unknown> =>
    this.#ask(id, 'Run the workflow?', async () => {
      const added = this.#take(id);
      if (added.length)
        await this.#host.commit((state) => ({
          ...state,
          workflows: state.workflows?.map((item) =>
            item.id === id
              ? { ...item, providers: [...new Set([...item.providers, ...added])] }
              : item,
          ),
        }));
      this.#host.close();
      void this.#begin(id, event, true).catch((error) => this.#host.fail(error));
    });

  /** Something the person tapped on a phone. What was not agreed here yet stops it. */
  async fromPhone(id: string, key: string): Promise<void> {
    const item = this.#find(id);
    const event =
      key === 'hand' && item.on === 'hand'
        ? { key, kind: '' as const, number: 0, title: '' }
        : workflowExamples(
            item,
            (await this.#host.board(item.projectId)) ?? { issues: [], pulls: [], runs: [] },
            this.#project(item.projectId).branch,
          ).find((entry) => entry.key === key);
    if (!event) throw new Error('What it should run on is not there any more.');
    void this.#begin(id, event, true).catch((error) => this.#host.fail(error));
  }

  async action(action: string, id: string): Promise<unknown> {
    const host = this.#host;
    if (action === 'workflow-new') return host.modal('New workflow', presetDialog(id));
    if (action === 'workflow-open') return host.open(id);
    if (action === 'workflow-delete')
      return host.modal('Delete this workflow?', dropDialog(this.#find(id)));
    if (action === 'workflow-drop') {
      const { projectId } = this.#find(id);
      await host.commit((state) => removeWorkflow(state, id));
      host.close();
      return host.back(projectId);
    }
    if (action === 'workflow-agree') {
      const go = this.#agreed?.key === id ? this.#agreed.go : undefined;
      host.close();
      return go?.();
    }
    const [first, rest] = splitKey(id);
    if (action === 'workflow-add') {
      const made = newId();
      await host.commit((state) =>
        addWorkflow(state, {
          id: made,
          projectId: rest,
          preset: first as WorkflowPreset,
          block: blockId,
        }),
      );
      host.close();
      return host.open(made);
    }
    if (action === 'workflow-try') {
      const item = this.#find(first);
      const board = await host.board(item.projectId);
      const event =
        board &&
        workflowExamples(item, board, this.#project(item.projectId).branch).find(
          ({ key }) => key === rest,
        );
      if (!event) throw new Error('It is not there any more.');
      return this.#byHand(first, event);
    }
    if (action === 'workflow-no') {
      await host.commit((state) => answerRun(state, first, rest, false));
      return host.render();
    }
    return undefined;
  }

  /** The person's yes. A comment goes out first, and the blocks after it run only then. */
  async answer(form: HTMLFormElement): Promise<void> {
    const host = this.#host;
    const [id, runId] = splitKey(form.dataset.id ?? '');
    const item = this.#find(id);
    const run = this.#run(id, runId);
    const asks = run?.asks;
    if (!asks || this.#answering.has(runId)) return;
    const text = String(new FormData(form).get('text') ?? '').trim();
    if (asks.kind === 'comment' && !text) throw new Error('Write something first.');
    const project = this.#project(item.projectId);
    this.#answering.add(runId);
    this.#going.add(runId);
    try {
      // First, so that a crash in the middle can never post it a second time.
      await host.commit((state) => answerRun(state, id, runId, true));
      if (asks.kind === 'comment') {
        const { number, title } = run.event;
        const by = host
          .state()
          .agents.filter((agent) =>
            allBlocks(item.flow).some(
              (block) =>
                block.id in asks.results && 'agentId' in block && block.agentId === agent.id,
            ),
          )
          .map(({ name }) => name)
          .join(', ');
        try {
          await codeStep('comment', {
            repo: project.repo,
            number,
            body: by && !project.unsigned ? `${text}\n\n${agentNote}` : text,
          });
        } catch (error) {
          // What was typed comes back with the reason.
          await host.commit((state) =>
            settleRun(state, id, runId, {
              state: 'waiting',
              asks: { ...asks, text },
              note: message(error),
            }),
          );
          return;
        }
        await host.commit((state) =>
          logProject(state, project.id, { what: 'commented', number, title, by }),
        );
        void host.board(project.id, true);
      }
      this.#answering.delete(runId);
      await this.#go(id, runId, { after: asks.at, results: asks.results });
    } finally {
      this.#answering.delete(runId);
      this.#going.delete(runId);
      host.render();
    }
  }
}

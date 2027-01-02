import {
  allBlocks,
  decodeFlow,
  eventId,
  flowProblems,
  type Block,
  type FlowContext,
} from './flow.js';
import type { RunReport } from './flow-run.js';
import { addMessage, createRoom } from './index.js';
import { addProjectRoom } from './projects.js';
import type { Device, Workspace } from './types.js';

/**
 * Blocks that a project starts by itself. They are kept apart from automations, because an older
 * Maxelle on another device refuses blocks it does not know and leaves whole records alone.
 */
export interface Workflow {
  id: string;
  projectId: string;
  title: string;
  on: WorkflowStart;
  /** The label that starts it. */
  label: string;
  flow: Block[];
  enabled: boolean;
  /** Runs it may start by itself in one day. What is over the limit waits for the next day. */
  perDay: number;
  /** Thousands of tokens after which work on the code stops. Missing without a limit. */
  tokens?: number;
  count: { day: string; runs: number };
  /** What was there or was done already, so the same thing never starts it twice. */
  seen: string[];
  /** Issues and pull requests up to this number are older than the switch. */
  after: number;
  /** The computer that runs it. */
  runsOn?: Device;
  /** Model providers the person agreed to show the code of the project to. */
  providers: string[];
  createdAt: string;
  runs: WorkflowRun[];
}
export type WorkflowStart = NonNullable<FlowContext['on']>;
export interface WorkflowEvent {
  key: string;
  kind: 'issue' | 'pull' | 'run' | '';
  /** Of the issue, the pull request or the run on GitHub. 0 when nothing started it. */
  number: number;
  title: string;
}
export interface WorkflowRun {
  id: string;
  at: string;
  event: WorkflowEvent;
  roomId: string;
  /** The computer it runs on, which alone can go on with it. */
  on?: Device;
  state: 'running' | 'waiting' | 'done' | 'failed' | 'stopped';
  /** What it ended with. */
  note: string;
  /** What the person is asked, and the results so far, so it goes on after a restart too. */
  asks?: NonNullable<RunReport['asks']>;
}
/** What GitHub said about a project, as far as a start needs it. */
export interface WorkflowBoard {
  issues: readonly { number: number; title: string; labels: readonly string[] }[];
  pulls: readonly { number: number; title: string; draft: boolean }[];
  /** The newest first. */
  runs: readonly { id: number; name: string; branch: string; state: string }[];
}

export const workflowLimits = {
  workflows: 40,
  perDay: 50,
  tokens: 100_000,
  runs: 20,
  seen: 500,
  title: 80,
  label: 50,
} as const;
export const workflowStarts: readonly WorkflowStart[] = [
  'issue',
  'label',
  'pull',
  'failed',
  'hand',
];

const all = (state: Workspace): readonly Workflow[] => state.workflows ?? [];
export const workflowsOf = (state: Workspace, projectId: string): Workflow[] =>
  all(state).filter((item) => item.projectId === projectId);
export const workflowOfRoom = (
  state: Workspace,
  roomId: string,
): { workflow: Workflow; run: WorkflowRun } | undefined => {
  for (const workflow of all(state)) {
    const run = workflow.runs.find((entry) => entry.roomId === roomId);
    if (run) return { workflow, run };
  }
  return undefined;
};

const dayKey = (date: Date) =>
  [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
const contextOf = (state: Workspace, on: WorkflowStart): FlowContext => ({
  agents: new Set(state.agents.map(({ id }) => id)),
  on,
});

function change(state: Workspace, id: string, next: (item: Workflow) => Workflow): Workspace {
  if (!all(state).some((item) => item.id === id))
    throw new Error('This workflow is not here any more.');
  return { ...state, workflows: all(state).map((item) => (item.id === id ? next(item) : item)) };
}

/** Everything on the board that fits the start, the oldest first. */
function matching(
  { on, label }: Pick<Workflow, 'on' | 'label'>,
  board: WorkflowBoard,
  branch: string,
): WorkflowEvent[] {
  const upwards = (a: WorkflowEvent, b: WorkflowEvent) => a.number - b.number;
  if (on === 'pull')
    return board.pulls
      .filter(({ draft }) => !draft)
      .map(({ number, title }) => ({ key: `pull:${number}`, kind: 'pull' as const, number, title }))
      .sort(upwards);
  if (on === 'issue' || on === 'label')
    return board.issues
      .filter(
        ({ labels }) =>
          on === 'issue' ||
          (!!label && labels.some((name) => name.toLowerCase() === label.toLowerCase())),
      )
      .map(({ number, title }) => ({
        key: `${on}:${number}`,
        kind: 'issue' as const,
        number,
        title,
      }))
      .sort(upwards);
  if (on !== 'failed') return [];
  const last = new Map<string, WorkflowBoard['runs'][number]>();
  for (const run of board.runs)
    if (run.branch === branch && ['passed', 'failed'].includes(run.state) && !last.has(run.name))
      last.set(run.name, run);
  return [...last.values()]
    .filter(({ state }) => state === 'failed')
    .map(({ id, name }) => ({ key: `run:${id}`, kind: 'run' as const, number: id, title: name }))
    .sort(upwards);
}

/** What the person may try it on. */
export const workflowExamples = (
  item: Workflow,
  board: WorkflowBoard,
  branch: string,
): WorkflowEvent[] =>
  matching({ on: item.on === 'label' ? 'issue' : item.on, label: '' }, board, branch).reverse();

/** What should start it now. */
export function dueEvents(
  item: Workflow,
  board: WorkflowBoard,
  branch: string,
  now = new Date(),
): WorkflowEvent[] {
  if (!item.enabled) return [];
  const used = item.count.day === dayKey(now) ? item.count.runs : 0;
  const open = item.runs.filter(({ state }) => state === 'waiting' || state === 'running').length;
  const room = Math.min(item.perDay - used, workflowLimits.runs - open);
  const seen = new Set(item.seen);
  return matching(item, board, branch)
    .filter(
      ({ key, number }) =>
        !seen.has(key) && ((item.on !== 'issue' && item.on !== 'pull') || number > item.after),
    )
    .slice(0, Math.max(0, room));
}

/** Ready blocks to begin with. */
export type WorkflowPreset = 'answer' | 'build' | 'review' | 'repair' | 'empty';
export function addWorkflow(
  state: Workspace,
  {
    id,
    projectId,
    preset,
    block,
  }: { id: string; projectId: string; preset: WorkflowPreset; block: () => string },
  now = new Date(),
): Workspace {
  if (all(state).length >= workflowLimits.workflows)
    throw new Error('There are too many workflows. Delete one first.');
  const [first, second = first] = state.agents;
  const agentId = second!.id;
  const made = ((): Pick<Workflow, 'title' | 'on' | 'label' | 'flow'> => {
    if (preset === 'answer') {
      const answer = block();
      return {
        title: 'Answer new issues',
        on: 'issue',
        label: '',
        flow: [
          {
            id: answer,
            type: 'agent',
            agentId,
            instruction:
              'Write a short, friendly answer to this issue, in the language it is written in. Thank the author. If something needed to understand it is missing, ask for it. Promise nothing. Return only the answer.',
            web: '',
          },
          { id: block(), type: 'comment', text: `{{${answer}}}` },
        ],
      };
    }
    if (preset === 'build')
      return {
        title: 'Build what I label',
        on: 'label',
        label: 'maxelle',
        flow: [
          {
            id: block(),
            type: 'session',
            agentId,
            instruction:
              'Do what this issue asks for. Keep the change small, add or update tests and run them. Say at the end what you changed and what you could not check.',
          },
          { id: block(), type: 'notify', text: `Ready to look at: {{${eventId}}}` },
        ],
      };
    if (preset === 'review') {
      const read = block();
      return {
        title: 'Read new pull requests',
        on: 'pull',
        label: '',
        flow: [
          { id: read, type: 'review', agentId },
          { id: block(), type: 'comment', text: `{{${read}}}` },
        ],
      };
    }
    if (preset === 'repair')
      return {
        title: 'Repair failed tests',
        on: 'failed',
        label: '',
        flow: [
          {
            id: block(),
            type: 'session',
            agentId,
            instruction:
              'A run of GitHub Actions failed on the main branch. Run the tests of the project here, find out why they fail and fix the cause, not the test. Say at the end what it was.',
          },
          { id: block(), type: 'notify', text: `A repair is ready to look at: {{${eventId}}}` },
        ],
      };
    return { title: 'New workflow', on: 'hand', label: '', flow: [] };
  })();
  return {
    ...state,
    workflows: [
      ...all(state),
      {
        id,
        projectId,
        ...made,
        enabled: false,
        perDay: 10,
        count: { day: '', runs: 0 },
        seen: [],
        after: 0,
        providers: [],
        createdAt: now.toISOString(),
        runs: [],
      },
    ],
  };
}

const tokensOf = (value: unknown): number =>
  typeof value === 'number' && value >= 1 ? Math.min(workflowLimits.tokens, Math.round(value)) : 0;

export type WorkflowPatch = Partial<
  Pick<Workflow, 'title' | 'on' | 'label' | 'perDay' | 'tokens' | 'flow' | 'providers'>
>;
/** One that is left unfinished, or starts on something else now, is switched off. */
export const saveWorkflow = (state: Workspace, id: string, patch: WorkflowPatch): Workspace =>
  change(state, id, (item) => {
    const flow = decodeFlow(patch.flow ?? item.flow, true);
    if (!flow) throw new Error('That is too much for one workflow. Shorten it or remove a block.');
    const on = patch.on ?? item.on;
    const label = (patch.label ?? item.label).trim().slice(0, workflowLimits.label);
    const { tokens: before, ...rest } = item;
    const tokens = tokensOf(patch.tokens ?? before);
    const next: Workflow = {
      ...rest,
      ...(tokens ? { tokens } : {}),
      title: patch.title?.trim().slice(0, workflowLimits.title) || item.title,
      on,
      label,
      perDay: Math.min(
        workflowLimits.perDay,
        Math.max(1, Math.round(patch.perDay ?? item.perDay) || item.perDay),
      ),
      flow,
      providers: patch.providers ?? item.providers,
    };
    const moved = on !== item.on || label !== item.label;
    return { ...next, enabled: item.enabled && !moved && !workflowProblems(state, next).size };
  });

/** Blocks that miss something whatever the connected services are, and a start without a label. */
export function workflowProblems(
  state: Workspace,
  item: Pick<Workflow, 'on' | 'label' | 'flow'>,
  services?: FlowContext['services'],
): Map<string, string> {
  const found = flowProblems(item.flow, { ...contextOf(state, item.on), services });
  if (item.on === 'label' && !item.label) found.set('', 'Say which label starts it.');
  return found;
}

/** From now on. What is on the board already does not start it. */
export const startWorkflow = (
  state: Workspace,
  id: string,
  {
    board,
    branch,
    device,
    providers,
  }: {
    board: WorkflowBoard;
    branch: string;
    device?: Device | undefined;
    providers: readonly string[];
  },
): Workspace =>
  change(state, id, (item) => {
    if (item.on === 'hand') throw new Error('It starts only when you run it.');
    if (workflowProblems(state, item).size) throw new Error('Finish the marked blocks first.');
    return {
      ...item,
      enabled: true,
      seen: matching(item, board, branch)
        .map(({ key }) => key)
        .slice(-workflowLimits.seen),
      after: Math.max(0, ...[...board.issues, ...board.pulls].map(({ number }) => number)),
      providers: [...new Set([...item.providers, ...providers])],
      ...(device ? { runsOn: device } : {}),
    };
  });
export const stopWorkflow = (state: Workspace, id: string): Workspace =>
  change(state, id, (item) => ({ ...item, enabled: false }));
export const removeWorkflow = (state: Workspace, id: string): Workspace => ({
  ...state,
  workflows: all(state).filter((item) => item.id !== id),
});

export const eventText = ({ kind, number, title }: WorkflowEvent): string =>
  kind === 'run' ? title : number ? `#${number} ${title}` : 'Started by you';

/**
 * Claims what started it and opens its conversation in one change, so neither a second delivery
 * nor an interrupted start runs it twice. Nothing changes when it was claimed before.
 */
export function beginWorkflow(
  state: Workspace,
  id: string,
  {
    event,
    runId,
    roomId,
    byHand,
    device,
    now = new Date(),
  }: {
    event: WorkflowEvent;
    runId: string;
    roomId: string;
    byHand: boolean;
    device?: Device | undefined;
    now?: Date;
  },
): Workspace {
  const item = all(state).find((entry) => entry.id === id);
  if (!item) throw new Error('This workflow is not here any more.');
  if (!byHand && item.seen.includes(event.key)) return state;
  const agents = new Set(state.agents.map((agent) => agent.id));
  const wanted = [
    ...new Set(
      allBlocks(item.flow).flatMap((block) =>
        'agentId' in block && agents.has(block.agentId) ? [block.agentId] : [],
      ),
    ),
  ];
  const at = now.toISOString();
  const title = event.number ? eventText(event) : item.title;
  const talked = addMessage(
    createRoom(state, {
      id: roomId,
      title: title.slice(0, 80),
      agentIds: wanted.length ? wanted : [state.agents[0]!.id],
      createdAt: at,
    }),
    roomId,
    {
      role: 'user',
      text: `${item.title}: ${eventText(event)}`,
      automated: true,
      createdAt: now,
    },
  );
  const day = dayKey(now);
  const used = item.count.day === day ? item.count.runs : 0;
  const run: WorkflowRun = {
    id: runId,
    at,
    event,
    roomId,
    ...(device ? { on: device } : {}),
    state: 'running',
    note: '',
  };
  return change(addProjectRoom(talked, item.projectId, roomId), id, (entry) => ({
    ...entry,
    ...(byHand
      ? {}
      : {
          seen: [...entry.seen, event.key].slice(-workflowLimits.seen),
          count: { day, runs: used + 1 },
        }),
    runs: kept([...entry.runs, run]),
  }));
}
/** What still waits is never pushed out by newer runs. */
function kept(runs: WorkflowRun[]): WorkflowRun[] {
  let over = runs.length - workflowLimits.runs;
  return runs.filter(({ state }) => {
    if (over <= 0 || state === 'waiting' || state === 'running') return true;
    over--;
    return false;
  });
}

const changeRun = (
  state: Workspace,
  id: string,
  runId: string,
  next: (run: WorkflowRun) => WorkflowRun,
): Workspace =>
  change(state, id, (item) => ({
    ...item,
    runs: item.runs.map((run) => (run.id === runId ? next(run) : run)),
  }));

/** Where a run stands after its blocks ran as far as they could. */
export const settleRun = (
  state: Workspace,
  id: string,
  runId: string,
  report: Pick<RunReport, 'state' | 'asks'> & { note: string },
): Workspace =>
  changeRun(state, id, runId, ({ asks: _, ...run }) => {
    // Stopped by the person while a block was still at work.
    if (run.state === 'stopped') return run;
    const note = report.note.slice(0, 300);
    return report.asks
      ? { ...run, state: 'waiting', note, asks: report.asks }
      : { ...run, state: report.state === 'failed' ? 'failed' : 'done', note };
  });
/** Takes the question away with the answer, so a second click finds nothing to send. */
export const answerRun = (state: Workspace, id: string, runId: string, yes: boolean): Workspace =>
  changeRun(state, id, runId, ({ asks: _, ...run }) => ({
    ...run,
    state: yes ? 'running' : 'stopped',
    note: yes ? '' : 'You stopped it.',
  }));

/** Runs this computer left behind when Maxelle was closed. */
export function dropLostRuns(
  state: Workspace,
  device: string | undefined,
  going: ReadonlySet<string>,
): Workspace {
  const lost = (run: WorkflowRun) =>
    run.state === 'running' && !going.has(run.id) && run.on?.id === device;
  if (!all(state).some(({ runs }) => runs.some(lost))) return state;
  return {
    ...state,
    workflows: all(state).map((item) => ({
      ...item,
      runs: item.runs.map((run) =>
        lost(run)
          ? { ...run, state: 'failed' as const, note: 'Maxelle was closed while it ran.' }
          : run,
      ),
    })),
  };
}

const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(value);
const isTime = (value: unknown): value is string =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value));
const words = (value: unknown, most: number) =>
  typeof value === 'string' ? value.slice(0, most) : '';
const number = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const decodeDevice = (value: unknown): Device | undefined =>
  isRecord(value) && isId(value.id)
    ? { id: value.id, name: words(value.name, 80) || 'Computer' }
    : undefined;
function decodeRun(value: unknown): WorkflowRun[] {
  if (!isRecord(value) || !isRecord(value.event)) return [];
  const { id, at, roomId, state, event, asks } = value;
  if (!isId(id) || !isId(roomId) || !isTime(at)) return [];
  const known = (['running', 'waiting', 'done', 'failed', 'stopped'] as const).find(
    (one) => one === state,
  );
  const kind = (['issue', 'pull', 'run', ''] as const).find((one) => one === event.kind);
  if (!known || kind === undefined) return [];
  const on = decodeDevice(value.on);
  const asked: WorkflowRun['asks'] =
    isRecord(asks) && isRecord(asks.results) && (asks.kind === 'comment' || asks.kind === 'approve')
      ? {
          at: words(asks.at, 40),
          kind: asks.kind,
          text: words(asks.text, 20_000),
          results: Object.fromEntries(
            Object.entries(asks.results)
              .filter(([key, text]) => /^[a-z0-9-]{1,40}$/.test(key) && typeof text === 'string')
              .slice(0, 31)
              .map(([key, text]) => [key, words(text, 7000)]),
          ),
        }
      : undefined;
  if (known === 'waiting' && !asked) return [];
  return [
    {
      id,
      at,
      roomId,
      ...(on ? { on } : {}),
      state: known,
      note: words(value.note, 300),
      event: {
        key: words(event.key, 80),
        kind,
        number: number(event.number),
        title: words(event.title, 300),
      },
      ...(known === 'waiting' && asked ? { asks: asked } : {}),
    },
  ];
}

/** An entry that cannot be read is left out. */
export function decodeWorkflows(value: unknown): Workflow[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value
    .flatMap((entry: unknown): Workflow[] => {
      if (!isRecord(entry)) return [];
      const { id, projectId, title, createdAt } = entry;
      const runsOn = decodeDevice(entry.runsOn);
      const on = workflowStarts.find((one) => one === entry.on);
      const flow = decodeFlow(entry.flow, true);
      if (!isId(id) || seen.has(id) || !isId(projectId) || !isTime(createdAt) || !on || !flow)
        return [];
      seen.add(id);
      const count = isRecord(entry.count) ? entry.count : {};
      const texts = (list: unknown, most: number) =>
        (Array.isArray(list) ? list : []).filter(
          (one): one is string => typeof one === 'string' && one.length <= most,
        );
      return [
        {
          id,
          projectId,
          title: words(title, workflowLimits.title).trim() || 'Workflow',
          on,
          label: words(entry.label, workflowLimits.label),
          flow,
          enabled: entry.enabled === true,
          perDay: Math.min(workflowLimits.perDay, Math.max(1, number(entry.perDay) || 10)),
          ...(tokensOf(entry.tokens) ? { tokens: tokensOf(entry.tokens) } : {}),
          count: { day: words(count.day, 10), runs: number(count.runs) },
          seen: texts(entry.seen, 80).slice(-workflowLimits.seen),
          after: number(entry.after),
          providers: texts(entry.providers, 48).slice(0, 12),
          ...(runsOn ? { runsOn } : {}),
          createdAt,
          runs: (Array.isArray(entry.runs) ? entry.runs : [])
            .flatMap(decodeRun)
            .slice(-2 * workflowLimits.runs),
        },
      ];
    })
    .slice(0, workflowLimits.workflows);
}

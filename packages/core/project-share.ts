import { projectOfRoom } from './projects.js';
import type { Device, Workspace } from './types.js';
import { workflowExamples, type WorkflowBoard, type WorkflowEvent } from './workflows.js';

/**
 * What one computer shows a phone of a project, while work from the phone is on there. It is only a
 * copy: whether the phone may start work is kept on that computer, and nothing synced turns it on.
 */
export interface ProjectShare {
  /** Of the project. */
  id: string;
  device: Device;
  at: string;
  issues: { number: number; title: string; labels: string[] }[];
  pulls: { number: number; title: string; draft: boolean }[];
  /** The newest first. */
  runs: { id: number; name: string; branch: string; state: string }[];
}
/** A workflow the person started on a phone, for the computer of the share. */
export interface ProjectAsk {
  id: string;
  projectId: string;
  workflowId: string;
  at: string;
  /** One of the events of the copy, or `hand`. */
  event: string;
}

export const shareLimits = { items: 50, runs: 10, asks: 20 } as const;
/** An old tap would only surprise. */
const freshMs = 12 * 60 * 60_000;

const shares = (state: Workspace): readonly ProjectShare[] => state.projectShares ?? [];
export const shareOf = (state: Workspace, projectId: string): ProjectShare | undefined =>
  shares(state).find(({ id }) => id === projectId);
/** The computer that does the work of this conversation of a project. */
export const shareOfRoom = (state: Workspace, roomId: string): ProjectShare | undefined => {
  const project = projectOfRoom(state, roomId);
  return project && shareOf(state, project.id);
};

/** The same content leaves the old copy alone, so that nothing has to sync. */
export function shareProject(
  state: Workspace,
  projectId: string,
  device: Device,
  { issues, pulls, runs }: WorkflowBoard,
  now = new Date(),
): Workspace {
  if (!state.projects?.some(({ id }) => id === projectId)) return state;
  const [next] = decodeProjectShares([
    { id: projectId, device, at: now.toISOString(), issues, pulls, runs },
  ]);
  const before = shareOf(state, projectId);
  const same =
    before && JSON.stringify({ ...before, at: '' }) === JSON.stringify({ ...next, at: '' });
  if (!next || same) return state;
  return {
    ...state,
    projectShares: [...shares(state).filter((entry) => entry !== before), next],
  };
}
export const unshareProject = (state: Workspace, projectId: string): Workspace =>
  shareOf(state, projectId)
    ? { ...state, projectShares: shares(state).filter(({ id }) => id !== projectId) }
    : state;

/** What a workflow can be started on from a phone. Empty when it starts on nothing. */
export function sharedExamples(state: Workspace, workflowId: string): WorkflowEvent[] {
  const item = state.workflows?.find(({ id }) => id === workflowId);
  const share = item && shareOf(state, item.projectId);
  const project = item && state.projects?.find(({ id }) => id === item.projectId);
  if (!item || !share || !project || item.on === 'hand') return [];
  return workflowExamples(item, share, project.branch);
}

/** The second tap on the same thing changes nothing while the first one waits. */
export function askWorkflow(
  state: Workspace,
  workflowId: string,
  event: string,
  now = new Date(),
): Workspace {
  const item = state.workflows?.find(({ id }) => id === workflowId);
  if (!item) throw new Error('This workflow is not here any more.');
  if (!shareOf(state, item.projectId))
    throw new Error('Turn on work from your phone for this project on your computer first.');
  const before = state.projectAsks ?? [];
  if (before.some((ask) => ask.workflowId === workflowId && ask.event === event)) return state;
  const ask = {
    id: crypto.randomUUID(),
    projectId: item.projectId,
    workflowId,
    at: now.toISOString(),
    event,
  };
  return { ...state, projectAsks: [...before, ask].slice(-shareLimits.asks) };
}
export const dropProjectAsk = (state: Workspace, id: string): Workspace => ({
  ...state,
  projectAsks: (state.projectAsks ?? []).filter((ask) => ask.id !== id),
});
/** What this computer has to start, and what is too old or has nobody left to do it. */
export function projectAsksFor(
  state: Workspace,
  device: string,
  now = new Date(),
): { due: ProjectAsk[]; stale: ProjectAsk[] } {
  const due: ProjectAsk[] = [];
  const stale: ProjectAsk[] = [];
  for (const ask of state.projectAsks ?? []) {
    const share = shareOf(state, ask.projectId);
    if (!share || now.getTime() - Date.parse(ask.at) > freshMs) stale.push(ask);
    else if (share.device.id === device) due.push(ask);
  }
  return { due, stale };
}

type Fields = Record<string, unknown>;
const fieldsOf = (value: unknown): Fields =>
  typeof value === 'object' && value !== null ? (value as Fields) : {};
const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w.-]{1,128}$/.test(value);
const isTime = (value: unknown): value is string =>
  typeof value === 'string' && !Number.isNaN(Date.parse(value));
const words = (value: unknown, max: number) =>
  typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim().slice(0, max) : '';
const list = (value: unknown, max: number): Fields[] =>
  Array.isArray(value) ? value.slice(0, max).map(fieldsOf) : [];
const numbered = (value: unknown, max: number) =>
  list(value, max).filter(({ number }) => Number.isSafeInteger(number) && (number as number) > 0);

export function decodeProjectShares(value: unknown): ProjectShare[] {
  const seen = new Set<string>();
  return list(value, 50).flatMap(({ id, device, at, issues, pulls, runs }) => {
    const { id: deviceId, name } = fieldsOf(device);
    if (!isId(id) || seen.has(id) || !isId(deviceId) || !isTime(at)) return [];
    seen.add(id);
    return [
      {
        id,
        device: { id: deviceId, name: words(name, 80) || 'Computer' },
        at,
        issues: numbered(issues, shareLimits.items).map(({ number, title, labels }) => ({
          number: number as number,
          title: words(title, 200),
          labels: (Array.isArray(labels) ? labels : [])
            .slice(0, 20)
            .map((label) => words(label, 50))
            .filter(Boolean),
        })),
        pulls: numbered(pulls, shareLimits.items).map(({ number, title, draft }) => ({
          number: number as number,
          title: words(title, 200),
          draft: draft === true,
        })),
        runs: list(runs, shareLimits.runs)
          .filter((run) => Number.isSafeInteger(run.id))
          .map((run) => ({
            id: run.id as number,
            name: words(run.name, 120),
            branch: words(run.branch, 200),
            state: words(run.state, 40),
          })),
      },
    ];
  });
}

export const decodeProjectAsks = (value: unknown): ProjectAsk[] =>
  (Array.isArray(value) ? value.slice(-shareLimits.asks) : [])
    .map(fieldsOf)
    .flatMap(({ id, projectId, workflowId, at, event }) =>
      isId(id) &&
      isId(projectId) &&
      isId(workflowId) &&
      isTime(at) &&
      typeof event === 'string' &&
      /^(?:hand|[a-z]+:\d{1,20})$/.test(event)
        ? [{ id, projectId, workflowId, at, event }]
        : [],
    );

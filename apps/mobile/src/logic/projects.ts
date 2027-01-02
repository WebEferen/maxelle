import {
  addProjectRoom,
  chatChoices,
  createRoom,
  eventText,
  messageTitle,
  newId,
  projectOfRoom,
  projectRooms,
  shareOf,
  sharedExamples,
  unreadCount,
  workflowsOf,
  type ChatChoice,
  type Project,
  type Workspace,
  type Workflow,
  type WorkflowRun,
} from '@maxelle/core';

/** The desktop gives the same name, and the first message takes its place. */
export const firstTitle = 'New conversation';

export function ago(iso: string, now: Date): string {
  const minutes = Math.floor((now.getTime() - Date.parse(iso)) / 60_000);
  if (!(minutes >= 1)) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? '1 day ago' : `${days} days ago`;
}

const short = (text: string, most = 160) => {
  const line = text.replace(/\s+/gu, ' ').trim();
  return line.length > most ? line.slice(0, most - 1).trimEnd() + '…' : line;
};

const runWords: Record<WorkflowRun['state'], string> = {
  running: 'Running',
  waiting: 'Waits for you',
  done: 'Done',
  failed: 'Failed',
  stopped: 'Stopped',
};

const waitingRuns = (workspace: Workspace, projectId: string) =>
  workflowsOf(workspace, projectId).flatMap((workflow) =>
    workflow.runs.flatMap((run) =>
      run.state === 'waiting' && run.asks ? [{ workflow, run, asks: run.asks }] : [],
    ),
  );

export function projectRows(workspace: Workspace) {
  return (workspace.projects ?? []).map((project) => {
    const share = shareOf(workspace, project.id);
    const waiting = waitingRuns(workspace, project.id).length;
    return {
      id: project.id,
      name: project.name,
      about: [project.repo, share ? `On ${share.device.name}` : 'Work from your phone is off']
        .filter(Boolean)
        .join(' · '),
      waiting: !waiting ? '' : waiting === 1 ? '1 waits for you' : `${waiting} wait for you`,
    };
  });
}

function lastRun(workflow: Workflow, now: Date): string {
  const run = workflow.runs.at(-1);
  if (!run) return 'Not run yet';
  return [`${runWords[run.state]} ${ago(run.at, now)}`, short(run.note, 80)]
    .filter(Boolean)
    .join(' · ');
}

export function projectPage(workspace: Workspace, id: string, now: Date) {
  const project = workspace.projects?.find((entry) => entry.id === id);
  if (!project) return undefined;
  const share = shareOf(workspace, id);
  const asks = workspace.projectAsks ?? [];
  return {
    project,
    share,
    computer: share?.device.name ?? 'your computer',
    conversations: projectRooms(workspace, project).map((room) => {
      const last = room.messages.at(-1);
      return {
        id: room.id,
        title: room.title,
        agentId: room.agentIds[0] ?? '',
        preview: last ? short(messageTitle(last), 120) : 'Nothing said yet',
        when: ago(last?.createdAt ?? room.createdAt, now),
        unread: unreadCount(room) > 0,
      };
    }),
    waiting: waitingRuns(workspace, id).map(({ workflow, run, asks }) => ({
      key: run.id,
      title: workflow.title,
      event: eventText(run.event),
      question: short(asks.text),
      computer: run.on?.name ?? share?.device.name ?? 'your computer',
    })),
    workflows: workflowsOf(workspace, id).map((workflow) => ({
      id: workflow.id,
      title: workflow.title,
      byHand: workflow.on === 'hand',
      last: lastRun(workflow, now),
      asked: asks.some((ask) => ask.workflowId === workflow.id),
      examples: sharedExamples(workspace, workflow.id),
    })),
  };
}

/** One change, so the room is never seen as an ordinary conversation. */
export function openConversation(
  workspace: Workspace,
  projectId: Project['id'],
  title: string = firstTitle,
): { workspace: Workspace; roomId: string } {
  const named = title.slice(0, 80).trim();
  const project = workspace.projects?.find((entry) => entry.id === projectId);
  const empty =
    project &&
    projectRooms(workspace, project).find((room) => room.title === named && !room.messages.length);
  if (empty) return { workspace, roomId: empty.id };
  const roomId = newId();
  const agent = workspace.agents.find(({ id }) => id === 'maxelle') ?? workspace.agents[0];
  const made = createRoom(workspace, {
    id: roomId,
    title: named,
    agentIds: agent ? [agent.id] : [],
  });
  return { workspace: addProjectRoom(made, projectId, roomId), roomId };
}

export interface Prepared {
  text: string;
  picked: ChatChoice[];
}
/**
 * The first words for an agent about `issue:5` or `pull:6`. The item goes as a name, so the
 * computer adds what it says as data, and no words of a stranger become a request of the person.
 */
export function prepared(
  workspace: Workspace,
  roomId: string,
  about: string,
): Prepared | undefined {
  const project = projectOfRoom(workspace, roomId);
  const [, kind, digits] = /^(issue|pull):(\d{1,9})$/.exec(about) ?? [];
  const share = project && shareOf(workspace, project.id);
  const number = Number(digits);
  const item = (kind === 'pull' ? share?.pulls : share?.issues)?.find(
    (entry) => entry.number === number,
  );
  if (!project || !share || !item || (kind !== 'issue' && kind !== 'pull')) return undefined;
  const name =
    chatChoices(workspace).find((choice) => choice.kind === 'project' && choice.id === project.id)
      ?.title ?? project.name;
  const title = `${name} #${number}`;
  return {
    text:
      kind === 'issue'
        ? `Do what &${title} asks for.`
        : `Read &${title} and tell me what you think.`,
    picked: [{ kind, id: `${project.id}.${number}`, title, size: 1, at: share.at }],
  };
}

import type { RoutineSignal, RoutineSource, RoutineState, AttentionState } from '@maxelle/emotion';
import type { Task, Workspace } from './types.js';

export type { RoutineSource, RoutineState } from '@maxelle/emotion';

/** A bounded, on-device record used only to recognize routines. */
export type ActivityRecord = RoutineSignal;

export type MemoryScope =
  | { kind: 'user' }
  | { kind: 'team' }
  | { kind: 'agent'; id: string }
  | { kind: 'group'; id: string }
  | { kind: 'room'; id: string };
export interface MemoryOrigin {
  kind: 'you' | 'agent' | 'answer' | 'routine' | 'onboarding';
  label: string;
  /** A routine ID, so forgetting the note also forgets the behaviour. */
  ref: string;
}
export interface MemoryNote {
  id: string;
  scope: MemoryScope;
  text: string;
  status: 'confirmed' | 'inferred';
  origin: MemoryOrigin;
  createdAt: string;
  updatedAt: string;
}

export type BriefSection = 'agreed' | 'open' | 'next';
export type BriefSource =
  | { kind: 'task'; id: string }
  | { kind: 'message'; roomId: string; messageId: string };
export interface BriefFact {
  section: BriefSection;
  text: string;
  source: BriefSource;
}
export interface Brief {
  id: string;
  routineId: string;
  eventId: string;
  title: string;
  startsAt: string;
  createdAt: string;
  reason: string;
  method: 'local-model' | 'rules';
  facts: BriefFact[];
}
/** What Maxelle did on its own, why, and which records it used. */
export interface AssistantAction {
  id: string;
  kind: 'asked' | 'prepared' | 'discarded' | 'suggested' | 'moved';
  title: string;
  reason: string;
  data: string[];
  at: string;
}
export interface AssistantConsents {
  /** Lets memory notes accompany a message sent to a cloud provider. */
  cloudMemory: boolean;
  /** Lets agents save notes after a turn. Missing means yes. */
  agentMemory?: boolean;
  /** Lets agents offer tasks in a browser. Missing means yes, because every task asks. */
  browserControl?: boolean;
  /** Lets agents offer tasks in the apps of this computer. Missing means no. */
  computerControl?: boolean;
  /** Lets agents offer tasks on the cloud computer of a paid plan. Missing means yes. */
  cloudControl?: boolean;
  /** Lets the model of a conversation look for promises and owed replies in it. Missing means no. */
  openItems?: boolean;
}
export interface AssistantState {
  onboardedAt: string;
  localModel: string;
  consents: AssistantConsents;
  routines: RoutineState;
  attention: AttentionState;
  activity: ActivityRecord[];
  memory: MemoryNote[];
  briefs: Brief[];
  actions: AssistantAction[];
  /** Overlapping meetings the user chose to keep. */
  keptOverlaps?: string[];
  /** Suggestions from habits the user turned down. */
  quietHabits?: string[];
}

export const assistantLimits = {
  activity: 400,
  memory: 300,
  briefs: 40,
  actions: 120,
  activityDays: 70,
} as const;

export function createAssistant(): AssistantState {
  return {
    onboardedAt: '',
    localModel: '',
    consents: { cloudMemory: false },
    routines: {
      enabled: false,
      sources: [],
      answers: [],
      asks: [],
      prepared: [],
      ratings: [],
    },
    attention: {
      enabled: false,
      notifications: false,
      energy: 'neutral',
      energyUntil: '',
      focusUntil: '',
      quietStart: '',
      quietEnd: '',
      history: [],
    },
    activity: [],
    memory: [],
    briefs: [],
    actions: [],
  };
}
export const assistantOf = (state: Workspace): AssistantState =>
  state.assistant ?? createAssistant();

export function patchAssistant(state: Workspace, patch: Partial<AssistantState>): Workspace {
  return { ...state, assistant: { ...assistantOf(state), ...patch } };
}

export const setConsent = (state: Workspace, patch: Partial<AssistantConsents>): Workspace =>
  patchAssistant(state, { consents: { ...assistantOf(state).consents, ...patch } });

function newestActivity(records: ActivityRecord[], now: Date): ActivityRecord[] {
  const oldest = new Date(now.getTime() - assistantLimits.activityDays * 86_400_000).toISOString();
  return records.filter((record) => record.at >= oldest).slice(-assistantLimits.activity);
}

/** Turning a source off also deletes what was already learned from it. */
export function setRoutineSources(
  state: Workspace,
  enabled: boolean,
  sources: RoutineSource[],
): Workspace {
  const assistant = assistantOf(state);
  const allowed = enabled ? [...new Set(sources)] : [];
  return patchAssistant(state, {
    routines: { ...assistant.routines, enabled, sources: allowed },
    activity: assistant.activity.filter((record) => allowed.includes(record.source)),
  });
}

/** Derives activity from one committed change, limited to permitted sources. */
export function observeActivity(before: Workspace, after: Workspace, now = new Date()): Workspace {
  const assistant = assistantOf(after);
  const { enabled, sources } = assistant.routines;
  if (!enabled || before === after) return after;
  const at = now.toISOString();
  const found: ActivityRecord[] = [];
  const add = (source: ActivityRecord['source'], id: string, title: string) => {
    if (sources.includes(source)) found.push({ id, source, title: title.slice(0, 200), at });
  };
  if (before.tasks !== after.tasks) {
    const previous = new Map(before.tasks.map((task) => [task.id, task]));
    const received = new Set(after.issueAutomation?.receipts.map((receipt) => receipt.taskId));
    for (const task of after.tasks) {
      const known = previous.get(task.id);
      // A task created by a connector says when the connector ran, not what you do.
      if (!known) add(received.has(task.id) ? 'connectors' : 'tasks', `${task.id}.new`, task.title);
      else if (!known.done && task.done) add('tasks', `${task.id}.done`, task.title);
    }
  }
  if (before.rooms !== after.rooms) {
    const previous = new Map(before.rooms.map((room) => [room.id, room.messages.length]));
    for (const room of after.rooms) {
      const fresh = room.messages.slice(previous.get(room.id) ?? 0);
      const own = fresh.filter((message) => message.role === 'user' && !message.automated).at(-1);
      if (own) add('threads', own.id, room.title);
    }
  }
  if (!found.length) return after;
  return patchAssistant(after, {
    activity: newestActivity([...assistant.activity, ...found], now),
  });
}

function noteText(value: string): string {
  const text = value.trim();
  if (!text) throw new Error('Enter a note.');
  if (text.length > 600) throw new Error('A note can contain up to 600 characters.');
  return text;
}
function checkScope(state: Workspace, scope: MemoryScope): MemoryScope {
  if (scope.kind === 'agent' && !state.agents.some((agent) => agent.id === scope.id))
    throw new Error('This agent no longer exists.');
  if (scope.kind === 'room' && !state.rooms.some((room) => room.id === scope.id))
    throw new Error('This conversation no longer exists.');
  if (scope.kind === 'group' && !state.roomGroups?.some((group) => group.id === scope.id))
    throw new Error('This group no longer exists.');
  return scope;
}

export function saveMemory(
  state: Workspace,
  note: Pick<MemoryNote, 'id' | 'text' | 'scope'> & Partial<Pick<MemoryNote, 'status' | 'origin'>>,
  now = new Date(),
): Workspace {
  const { memory } = assistantOf(state);
  const existing = memory.find((entry) => entry.id === note.id);
  if (!existing && memory.length >= assistantLimits.memory)
    throw new Error('Memory is full. Delete a note first.');
  const at = now.toISOString();
  const next: MemoryNote = {
    id: note.id,
    text: noteText(note.text),
    scope: checkScope(state, note.scope),
    // Editing or adding a note by hand is a confirmation.
    status: note.status ?? 'confirmed',
    origin: note.origin ?? existing?.origin ?? { kind: 'you', label: 'Added by you', ref: '' },
    createdAt: existing?.createdAt ?? at,
    updatedAt: at,
  };
  return patchAssistant(state, {
    memory: existing
      ? memory.map((entry) => (entry === existing ? next : entry))
      : [...memory, next],
  });
}
export function removeMemory(state: Workspace, id: string): Workspace {
  return patchAssistant(state, {
    memory: assistantOf(state).memory.filter((note) => note.id !== id),
  });
}

/**
 * Notes an agent may read for one reply. Agent notes stay out of rooms with other
 * participants because the reply becomes shared history there.
 */
export function visibleMemory(
  state: Workspace,
  target: { agentId: string; roomId: string; cloud: boolean },
): MemoryNote[] {
  const assistant = assistantOf(state);
  if (target.cloud && !assistant.consents.cloudMemory) return [];
  const room = state.rooms.find((entry) => entry.id === target.roomId);
  if (!room?.agentIds.includes(target.agentId)) return [];
  return assistant.memory.filter(({ scope, status, origin }) => {
    if (status !== 'confirmed') return false;
    if (scope.kind === 'agent')
      return scope.id === target.agentId && (room.agentIds.length === 1 || origin.kind === 'agent');
    if (scope.kind === 'group') return scope.id === room.groupId;
    return scope.kind === 'room' ? scope.id === room.id : true;
  });
}

export function logAction(state: Workspace, action: AssistantAction): Workspace {
  const { actions } = assistantOf(state);
  return patchAssistant(state, { actions: [...actions, action].slice(-assistantLimits.actions) });
}
export function saveBrief(state: Workspace, brief: Brief): Workspace {
  const { briefs } = assistantOf(state);
  return patchAssistant(state, {
    briefs: [
      ...briefs.filter(
        (entry) => entry.routineId !== brief.routineId || entry.eventId !== brief.eventId,
      ),
      brief,
    ].slice(-assistantLimits.briefs),
  });
}

const agreement =
  /(?:^|[^\p{L}])(?:agreed|decided|we will|approved|ustalon[eoy]|ustaliliśmy|zdecydowan[eoy]|zdecydowaliśmy|zatwierdzon[aeoy])(?=$|[^\p{L}])/iu;
const decision =
  /\?\s*$|(?:^|[^\p{L}])(?:decide|choose|pick|confirm|zdecydować|zdecyduj|wybrać|wybierz|potwierdzić|potwierdź)(?=$|[^\p{L}])/iu;
const excerpt = (text: string) => {
  const line = text.replace(/\s+/gu, ' ').trim();
  return line.length > 240 ? line.slice(0, 239) + '…' : line;
};
export { excerpt as briefExcerpt };

export interface BriefCandidate extends BriefFact {
  key: string;
  linked: boolean;
  updatedAt: string;
}
/** Facts with a source only. Messages without a recognizable role are left out. */
export function briefCandidates(
  state: Workspace,
  eventId: string,
  now = new Date(),
): BriefCandidate[] {
  const oldest = new Date(now.getTime() - 45 * 86_400_000).toISOString();
  const result: BriefCandidate[] = [];
  const doneAt = new Map(
    assistantOf(state)
      .activity.filter((record) => record.id.endsWith('.done'))
      .map((record) => [record.id.slice(0, -5), record.at]),
  );
  const taskSection = (task: Task): BriefSection | null => {
    if (!task.done) return decision.test(task.title) ? 'next' : 'open';
    return agreement.test(task.title) ? 'agreed' : null;
  };
  for (const task of state.tasks) {
    const section = taskSection(task);
    if (!section) continue;
    result.push({
      key: 't:' + task.id,
      section,
      text: excerpt(task.title),
      source: { kind: 'task', id: task.id },
      linked: task.eventId === eventId,
      updatedAt: doneAt.get(task.id) ?? (task.date ? task.date + 'T00:00:00.000Z' : ''),
    });
  }
  for (const room of state.rooms)
    for (const message of room.messages) {
      if (message.createdAt < oldest) continue;
      const section = agreement.test(message.text)
        ? 'agreed'
        : message.role === 'user' && decision.test(message.text)
          ? 'next'
          : null;
      if (!section) continue;
      result.push({
        key: 'm:' + message.id,
        section,
        text: excerpt(message.text),
        source: { kind: 'message', roomId: room.id, messageId: message.id },
        linked: false,
        updatedAt: message.createdAt,
      });
    }
  return result;
}

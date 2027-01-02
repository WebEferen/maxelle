import { decodeDecisions } from './decisions.js';
import { decodePlaceLinks, decodePlaces } from './places.js';
import { decodeQuestions } from './questions.js';
import { decodeLiveGrants } from './live.js';
import { decodeChecklist } from './checklist.js';
import { decodeTeam } from './team.js';
import type { FolderAsk } from './folder-offer.js';
import type { MessageControl } from './control.js';
import type { MessageRecall } from './recall.js';
import { decodePlanItem, type MessagePlan, type PlanRef } from './plan.js';
import { decodeAct } from './act-offer.js';
import { decodeConnect, type MessageConnect } from './connect-offer.js';
import { decodeNearby, type MessageNearby } from './nearby-offer.js';
import { decodePermit } from './permit-offer.js';
import { decodeProvider } from './provider-offer.js';
import { decodeFile, fileLimits, type MessageFile } from './files.js';
import { decodeWork, type MessageWork } from './work.js';
import { decodeAudit } from './audit.js';
import { decodeCalendars, decodeOutside } from './outside.js';
import { decodeServices } from './services.js';
import { decodeGoes } from './goes.js';
import { decodeFileAsks } from './file-asks.js';
import { decodeProjects } from './projects.js';
import { decodeProjectAsks, decodeProjectShares } from './project-share.js';
import { decodeWorkflows } from './workflows.js';
import { decodeDeletedDocuments, decodeDocumentActs, decodeDocuments } from './documents.js';
import { decodeSources } from './knowledge.js';
import { decodeChatRef, decodeMentions, decodePost, decodeRead } from './chat-mentions.js';
import {
  decodeMeetingOffer,
  decodeMeetings,
  meetingLink,
  type MessageMeeting,
} from './meetings.js';
import { decodeMindAsks, decodeMinds } from './mind-share.js';
import { decodeAutomationOffer, type MessageAutomation } from './automation-offer.js';
import { decodeFlow } from './flow.js';
import { decodeLearned, type MessageMemory } from './learning.js';
import { decodeAssistant } from './decode-assistant.js';
import { decodeProactive } from './decode-proactive.js';
import { efforts } from './types.js';
import type {
  Agent,
  ModelChoice,
  Automation,
  Device,
  CalendarEvent,
  Effort,
  IssueAutomation,
  IssueRule,
  Message,
  OutsideReply,
  MessageAsk,
  MessageStep,
  Profile,
  Room,
  RoomGroup,
  Settings,
  Task,
  TaskEvidence,
  Workspace,
} from './types.js';

// Persisted rows and IPC values are untrusted. Reconstruct known fields so
// incidental values (for example provider credentials) cannot be saved back.
function invalid(field: string): never {
  throw new Error(`Invalid workspace field: ${field}.`);
}
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function object(value: unknown, field: string): Record<string, unknown> {
  return isObject(value) ? value : invalid(field);
}
function string(value: unknown, field: string, max: number): string {
  return typeof value === 'string' && value.length <= max ? value : invalid(field);
}
function required(value: unknown, field: string, max: number): string {
  const result = string(value, field, max);
  return result.trim() ? result : invalid(field);
}
function id(value: unknown): string {
  return typeof value === 'string' && /^[a-zA-Z0-9._-]{1,128}$/.test(value) ? value : invalid('id');
}
function bool(value: unknown, field: string): boolean {
  return typeof value === 'boolean' ? value : invalid(field);
}
function list<T>(value: unknown, field: string, read: (entry: unknown) => T): T[] {
  if (!Array.isArray(value)) return invalid(field);
  return value.map((entry: unknown) => read(entry));
}
function distinct<T>(values: T[], key: (value: T) => string, field: string): T[] {
  const ids = new Set(values.map(key));
  return ids.size === values.length ? values : invalid(field);
}
function instant(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))
    return invalid('timestamp');
  const time = new Date(value);
  return Number.isFinite(time.getTime()) && time.toISOString() === value
    ? value
    : invalid('timestamp');
}
function civilDay(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return invalid('date');
  instant(`${value}T12:00:00.000Z`);
  return value;
}
function clock(value: unknown): string {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)
    ? value
    : invalid('time');
}
function optionalString(value: unknown, parse: (s: unknown) => string): string {
  return value === '' ? '' : parse(value);
}
function profile(value: unknown): Profile {
  const v = object(value, 'profile');
  return { name: string(v.name, 'name', 100), about: string(v.about, 'about', 4000) };
}
function effort(value: unknown): Effort {
  return efforts.find((level) => level === value) ?? invalid('effort');
}
function settings(value: unknown): Settings {
  const v = object(value, 'settings');
  const provider = required(v.provider, 'provider', 63);
  if (!/^[a-z][a-z0-9-]*$/.test(provider)) return invalid('provider');
  return {
    provider,
    model: required(v.model, 'model', 160),
    notifications: bool(v.notifications, 'notifications'),
    ...(v.dictation === undefined ? {} : { dictation: required(v.dictation, 'dictation', 10) }),
    ...(v.effort === undefined ? {} : { effort: effort(v.effort) }),
  };
}
function modelChoice(value: unknown): ModelChoice {
  const v = object(value, 'agent.model');
  const provider = required(v.provider, 'agent.model.provider', 63);
  if (!/^[a-z][a-z0-9-]*$/.test(provider)) return invalid('agent.model.provider');
  return {
    provider,
    model: required(v.model, 'agent.model.model', 160),
    ...(v.effort === undefined ? {} : { effort: effort(v.effort) }),
  };
}
function agent(value: unknown): Agent {
  const v = object(value, 'agent');
  return {
    id: id(v.id),
    name: required(v.name, 'agent.name', 80),
    role: string(v.role, 'agent.role', 160),
    instructions: string(v.instructions, 'agent.instructions', 4000),
    ...(v.model === undefined ? {} : { model: modelChoice(v.model) }),
  };
}
function step(value: unknown): MessageStep {
  const v = object(value, 'message.step');
  if (v.status !== 'ok' && v.status !== 'error') return invalid('message.step.status');
  return {
    connector: id(v.connector),
    connectorName: required(v.connectorName, 'message.step.connectorName', 100),
    tool: required(v.tool, 'message.step.tool', 180),
    status: v.status,
    detail: string(v.detail, 'message.step.detail', 600),
  };
}
export function parseSteps(value: unknown): MessageStep[] {
  const steps = list(value, 'message.steps', step);
  return steps.length <= 12 ? steps : invalid('message.steps');
}
function plan(value: unknown): MessagePlan {
  const v = object(value, 'message.plan');
  if (v.state !== 'added' && v.state !== 'proposed' && v.state !== 'undone')
    return invalid('message.plan.state');
  const items = list(
    v.items,
    'message.plan.items',
    (item) => decodePlanItem(item) ?? invalid('message.plan.items'),
  );
  const refs = list(v.refs, 'message.plan.refs', (entry): PlanRef => {
    const ref = object(entry, 'message.plan.refs');
    if (ref.kind !== 'task' && ref.kind !== 'event') return invalid('message.plan.refs');
    return { kind: ref.kind, id: id(ref.id) };
  });
  return items.length <= 8 && refs.length <= 8
    ? { state: v.state, items, refs }
    : invalid('message.plan');
}
function recall(value: unknown): MessageRecall {
  const v = object(value, 'message.recall');
  if (v.state !== 'asked' && v.state !== 'allowed' && v.state !== 'declined')
    return invalid('message.recall.state');
  const roomIds = list(v.roomIds, 'message.recall.roomIds', id);
  return roomIds.length <= 3
    ? { state: v.state, query: string(v.query, 'message.recall.query', 200), roomIds }
    : invalid('message.recall.roomIds');
}
function control(value: unknown): MessageControl {
  const v = object(value, 'message.control');
  if (v.state !== 'asked' && v.state !== 'allowed' && v.state !== 'declined')
    return invalid('message.control.state');
  if (v.target !== 'browser' && v.target !== 'computer' && v.target !== 'cloud')
    return invalid('message.control.target');
  return {
    state: v.state,
    target: v.target,
    task: required(v.task, 'message.control.task', 1000),
    ...(typeof v.then === 'string' && v.then ? { then: v.then.slice(0, 500) } : {}),
  };
}
function learned(value: unknown): MessageMemory {
  const v = object(value, 'message.memory');
  if (v.state !== 'saved' && v.state !== 'proposed' && v.state !== 'undone')
    return invalid('message.memory');
  return {
    state: v.state,
    items: list(
      v.items,
      'message.memory',
      (item) => decodeLearned(item) ?? invalid('message.memory'),
    ),
    refs: list(v.refs, 'message.memory', (ref) => {
      const r = object(ref, 'message.memory');
      return { id: id(r.id), before: string(r.before, 'message.memory', 600) };
    }),
  };
}
function offered(value: unknown): MessageAutomation {
  const v = object(value, 'message.automation');
  const offer = decodeAutomationOffer(v.offer);
  if (!offer || (v.state !== 'added' && v.state !== 'proposed' && v.state !== 'undone'))
    return invalid('message.automation');
  return { state: v.state, offer, id: optionalString(v.id, id) };
}
function connect(value: unknown): MessageConnect {
  const v = object(value, 'message.connect');
  const wanted = decodeConnect(v);
  if (!wanted || (v.state !== 'offered' && v.state !== 'connected' && v.state !== 'dismissed'))
    return invalid('message.connect');
  return { state: v.state, ...wanted };
}
function nearby(value: unknown): MessageNearby {
  return decodeNearby(value) ?? invalid('message.nearby');
}
function folder(value: unknown): FolderAsk {
  const v = object(value, 'message.folder');
  if (v.state !== 'asked' && v.state !== 'picked' && v.state !== 'declined')
    return invalid('message.folder');
  return { state: v.state, why: string(v.why, 'message.folder.why', 200) };
}
function meeting(value: unknown): MessageMeeting {
  const v = object(value, 'message.meeting');
  if (v.state !== 'offered' && v.state !== 'started' && v.state !== 'dismissed')
    return invalid('message.meeting');
  return { state: v.state, ...decodeMeetingOffer(v) };
}
export function parseFiles(value: unknown): MessageFile[] {
  const files = list(
    value,
    'message.files',
    (entry) => decodeFile(entry) ?? invalid('message.file'),
  );
  return files.length <= fileLimits.perMessage ? files : invalid('message.files');
}
export const parseWork = (value: unknown): MessageWork =>
  decodeWork(value) ?? invalid('message.work');
function ask(value: unknown): MessageAsk {
  const v = object(value, 'message.ask');
  if (v.state !== 'waiting' && v.state !== 'working' && v.state !== 'failed')
    return invalid('message.ask');
  const [go] = v.go === undefined ? [] : decodeDecisions([v.go]);
  return {
    state: v.state,
    agentIds: list(v.agentIds, 'message.ask', id),
    at: instant(v.at),
    ...(v.by === undefined ? {} : { by: device(v.by) }),
    ...(v.error === undefined ? {} : { error: string(v.error, 'message.ask', 300) }),
    ...(v.computer === true ? { computer: true as const } : {}),
    ...(v.service === undefined ? {} : { service: string(v.service, 'message.ask', 80) }),
    ...(v.document === undefined ? {} : { document: id(v.document) }),
    ...(go ? { go } : {}),
  };
}
export function parseOutside(value: unknown): OutsideReply {
  const v = object(value, 'message.outside');
  return {
    from: id(v.from),
    text: required(v.text, 'message.outside', 32000),
  };
}
/** Only a person names chats, and only agents read and write them. */
function chatFields(v: Record<string, unknown>) {
  if (v.role === 'user') {
    const mentions = decodeMentions(v.mentions);
    return mentions.length ? { mentions } : {};
  }
  const read = decodeRead(v.read),
    post = decodePost(v.post),
    from = decodeChatRef(v.from);
  return { ...(read ? { read } : {}), ...(post ? { post } : {}), ...(from ? { from } : {}) };
}
/** Another device may know of permissions this one does not. */
function permitField(v: Record<string, unknown>): Pick<Message, 'permit'> {
  const permit = v.role === 'assistant' ? decodePermit(v.permit) : undefined;
  return permit ? { permit } : {};
}
function providerField(v: Record<string, unknown>): Pick<Message, 'provider'> {
  const provider = v.role === 'assistant' ? decodeProvider(v.provider) : undefined;
  return provider ? { provider } : {};
}
function message(value: unknown): Message {
  const v = object(value, 'message');
  if (v.role !== 'user' && v.role !== 'assistant') return invalid('message.role');
  if (v.role === 'user' && v.agentId !== '') return invalid('message.agentId');
  return {
    id: id(v.id),
    role: v.role,
    agentId: v.role === 'user' ? '' : id(v.agentId),
    text: (v.files === undefined ? required : string)(v.text, 'message.text', 32000),
    createdAt: instant(v.createdAt),
    ...(v.outside === undefined || v.role !== 'assistant'
      ? {}
      : { outside: parseOutside(v.outside) }),
    ...(v.steps === undefined ? {} : { steps: parseSteps(v.steps) }),
    ...(v.plan === undefined ? {} : { plan: plan(v.plan) }),
    ...(v.recall === undefined ? {} : { recall: recall(v.recall) }),
    ...(v.control === undefined ? {} : { control: control(v.control) }),
    ...(v.memory === undefined ? {} : { memory: learned(v.memory) }),
    ...(v.automation === undefined ? {} : { automation: offered(v.automation) }),
    ...(v.connect === undefined ? {} : { connect: connect(v.connect) }),
    ...(v.nearby === undefined || v.role !== 'assistant' ? {} : { nearby: nearby(v.nearby) }),
    ...permitField(v),
    ...providerField(v),
    ...(v.meeting === undefined ? {} : { meeting: meeting(v.meeting) }),
    ...(v.folder === undefined ? {} : { folder: folder(v.folder) }),
    ...(v.act === undefined ? {} : { act: decodeAct(v.act) ?? invalid('message.act') }),
    ...(v.files === undefined ? {} : { files: parseFiles(v.files) }),
    ...(v.work === undefined ? {} : { work: parseWork(v.work) }),
    ...(v.sources === undefined || v.role !== 'assistant'
      ? {}
      : { sources: decodeSources(v.sources) }),
    ...chatFields(v),
    ...(v.automated === undefined ? {} : { automated: bool(v.automated, 'message.automated') }),
    ...(v.ask === undefined || v.role !== 'user' ? {} : { ask: ask(v.ask) }),
  };
}
function roomGroup(value: unknown): RoomGroup {
  const v = object(value, 'roomGroup');
  return {
    id: id(v.id),
    name: required(v.name, 'roomGroup.name', 80),
    createdAt: instant(v.createdAt),
  };
}
function room(value: unknown, agents: Set<string>, groups: Set<string>): Room {
  const v = object(value, 'room');
  const agentIds = distinct(list(v.agentIds, 'room.agentIds', id), (v) => v, 'room.agentIds');
  const members = new Set(agentIds);
  if (!members.size || agentIds.some((member) => !agents.has(member)))
    return invalid('room.agentIds');
  const messages = distinct(
    list(v.messages, 'room.messages', message),
    (v) => v.id,
    'room.messages',
  );
  if (messages.some((item) => item.role === 'assistant' && !members.has(item.agentId)))
    return invalid('room.messages.author');
  const groupId = v.groupId === undefined ? undefined : id(v.groupId);
  if (groupId !== undefined && !groups.has(groupId)) return invalid('room.groupId');
  // Automatic room titles can include all invited agents and exceed the manual title limit.
  const steps = decodeChecklist(v.list);
  const team = decodeTeam(v.team, agents);
  return {
    id: id(v.id),
    title: required(v.title, 'room.title', 32000),
    agentIds,
    messages,
    createdAt: instant(v.createdAt),
    ...(groupId === undefined ? {} : { groupId }),
    ...(v.readAt === undefined ? {} : { readAt: instant(v.readAt) }),
    ...(v.muted === undefined ? {} : { muted: bool(v.muted, 'room.muted') }),
    ...(v.pinned === undefined ? {} : { pinned: bool(v.pinned, 'room.pinned') }),
    ...(steps.length ? { list: steps } : {}),
    ...(team ? { team } : {}),
    ...(typeof v.teamStopped === 'string' ? { teamStopped: v.teamStopped.slice(0, 128) } : {}),
  };
}
function task(
  value: unknown,
  agents: Set<string>,
  rooms: Map<string, Set<string>>,
  events: Set<string>,
): Task {
  const v = object(value, 'task');
  const agentId = optionalString(v.agentId, id);
  if (agentId && !agents.has(agentId)) return invalid('task.agentId');
  const date = optionalString(v.date, civilDay),
    time = optionalString(v.time, clock);
  if (time && !date) return invalid('task.time');
  let source: Task['source'] = null;
  if (v.source !== null) {
    const ref = object(v.source, 'task.source');
    const roomId = id(ref.roomId),
      messageId = id(ref.messageId);
    if (!rooms.get(roomId)?.has(messageId)) return invalid('task.source');
    source = { roomId, messageId };
  }
  return {
    id: id(v.id),
    title: required(v.title, 'task.title', 500),
    agentId,
    date,
    time,
    reminderAt: optionalString(v.reminderAt, instant),
    done: bool(v.done, 'task.done'),
    source,
    ...(typeof v.eventId === 'string' && events.has(v.eventId) ? { eventId: v.eventId } : {}),
  };
}
function event(value: unknown): CalendarEvent {
  const v = object(value, 'event');
  const start = clock(v.start),
    end = clock(v.end);
  if (end <= start) return invalid('event.end');
  return {
    id: id(v.id),
    title: required(v.title, 'event.title', 500),
    date: civilDay(v.date),
    start,
    end,
    reminderAt: optionalString(v.reminderAt, instant),
    ...(typeof v.link === 'string' && meetingLink(v.link) ? { link: meetingLink(v.link) } : {}),
  };
}
function receipt(value: unknown): TaskEvidence {
  const v = object(value, 'automation.receipt');
  if (v.type !== 'issues' || v.action !== 'opened') return invalid('automation.receipt');
  return {
    taskId: id(v.taskId),
    sourceId: id(v.sourceId),
    deliveryId: id(v.deliveryId),
    receivedAt: instant(v.receivedAt),
    repository: string(v.repository, 'repository', 180),
    summary: string(v.summary, 'summary', 320),
    type: v.type,
    action: v.action,
  };
}
function automation(value: unknown, agents: Set<string>): IssueAutomation {
  const v = object(value, 'automation');
  const config = object(v.rule, 'automation.rule');
  const agentId = id(config.agentId);
  if (!agents.has(agentId)) return invalid('automation.rule.agentId');
  const rule: IssueRule = {
    agentId,
    sourceId: id(config.sourceId),
    sourceName: required(config.sourceName, 'sourceName', 100),
    enabled: bool(config.enabled, 'rule.enabled'),
    since: instant(config.since),
    atActivation: list(config.atActivation, 'rule.atActivation', id),
  };
  // Receipts outlive deletion of the created task so that a redelivery stays idempotent.
  const receipts = distinct(
    list(v.receipts, 'automation.receipts', receipt),
    (r) => `${r.sourceId}:${r.deliveryId}`,
    'automation.receipts',
  );
  return { rule, receipts };
}
function scheduled(value: unknown, agents: Set<string>): Automation {
  const v = object(value, 'automations');
  const agentId = id(v.agentId);
  if (!agents.has(agentId)) return invalid('automations.agentId');
  const days = list(v.days, 'automations.days', (day) =>
    typeof day === 'number' && Number.isInteger(day) && day >= 0 && day <= 6
      ? day
      : invalid('automations.days'),
  );
  return {
    id: id(v.id),
    title: required(v.title, 'automations.title', 80),
    agentId,
    instruction: required(v.instruction, 'automations.instruction', 4000),
    ...(v.mentions === undefined ? {} : { mentions: decodeMentions(v.mentions) }),
    days,
    time: clock(v.time),
    ...(v.web === true ? { web: true } : {}),
    ...(v.browser === true ? { browser: true } : {}),
    enabled: bool(v.enabled, 'automations.enabled'),
    roomId: optionalString(v.roomId, id),
    lastRun: optionalString(v.lastRun, civilDay),
    since: instant(v.since),
    ...(v.runsOn === undefined ? {} : { runsOn: device(v.runsOn) }),
    ...(v.flow === undefined ? {} : { flow: decodeFlow(v.flow) ?? invalid('automations.flow') }),
  };
}
function device(value: unknown): Device {
  const v = object(value, 'automations.runsOn');
  return { id: id(v.id), name: required(v.name, 'automations.runsOn.name', 80) };
}
export function parseWorkspace(value: unknown): Workspace {
  const v = object(value, 'workspace');
  if (v.version !== 1) return invalid('version');
  const agents = distinct(list(v.agents, 'agents', agent), (v) => v.id, 'agents');
  if (!agents.length) return invalid('agents');
  const agentIds = new Set(agents.map((a) => a.id));
  const roomGroups =
    v.roomGroups === undefined
      ? undefined
      : distinct(list(v.roomGroups, 'roomGroups', roomGroup), (g) => g.id, 'roomGroups');
  const groupIds = new Set(roomGroups?.map((g) => g.id));
  const rooms = distinct(
    list(v.rooms, 'rooms', (r) => room(r, agentIds, groupIds)),
    (r) => r.id,
    'rooms',
  );
  const messages = new Map(rooms.map((r) => [r.id, new Set(r.messages.map((m) => m.id))]));
  const events = distinct(list(v.events, 'events', event), (v) => v.id, 'events');
  const eventIds = new Set(events.map((item) => item.id));
  const tasks = distinct(
    list(v.tasks, 'tasks', (t) => task(t, agentIds, messages, eventIds)),
    (t) => t.id,
    'tasks',
  );
  const places = v.places === undefined ? undefined : decodePlaces(v.places);
  const placeLinks =
    v.placeLinks === undefined
      ? undefined
      : decodePlaceLinks(v.placeLinks, new Set(places?.map((place) => place.id)), {
          task: new Set(tasks.map((item) => item.id)),
          event: eventIds,
        });
  return {
    version: 1,
    profile: profile(v.profile),
    settings: settings(v.settings),
    agents,
    rooms,
    tasks,
    events,
    ...(places === undefined ? {} : { places }),
    ...(placeLinks === undefined ? {} : { placeLinks }),
    ...(v.outside === undefined ? {} : { outside: decodeOutside(v.outside) }),
    ...(v.services === undefined ? {} : { services: decodeServices(v.services) }),
    ...(v.calendars === undefined ? {} : { calendars: decodeCalendars(v.calendars) }),
    ...(v.goes === undefined ? {} : { goes: decodeGoes(v.goes) }),
    deliveredReminders: list(v.deliveredReminders ?? [], 'deliveredReminders', (r) =>
      required(r, 'reminder receipt', 256),
    ),
    ...(v.issueAutomation === undefined
      ? {}
      : { issueAutomation: automation(v.issueAutomation, agentIds) }),
    ...(v.assistant === undefined ? {} : { assistant: decodeAssistant(v.assistant) }),
    ...(v.proactive === undefined ? {} : { proactive: decodeProactive(v.proactive) }),
    ...(roomGroups === undefined ? {} : { roomGroups }),
    ...(v.audit === undefined ? {} : { audit: decodeAudit(v.audit) }),
    ...(v.minds === undefined ? {} : { minds: decodeMinds(v.minds) }),
    ...(v.mindAsks === undefined ? {} : { mindAsks: decodeMindAsks(v.mindAsks) }),
    ...(v.decisions === undefined ? {} : { decisions: decodeDecisions(v.decisions) }),
    ...(v.questions === undefined ? {} : { questions: decodeQuestions(v.questions) }),
    ...(v.live === undefined ? {} : { live: decodeLiveGrants(v.live) }),
    ...(v.fileAsks === undefined ? {} : { fileAsks: decodeFileAsks(v.fileAsks) }),
    ...(v.documents === undefined ? {} : { documents: decodeDocuments(v.documents) }),
    ...(v.deletedDocuments === undefined
      ? {}
      : { deletedDocuments: decodeDeletedDocuments(v.deletedDocuments) }),
    ...(v.documentSync === undefined ? {} : { documentSync: decodeDocumentActs(v.documentSync) }),
    ...(v.projects === undefined ? {} : { projects: decodeProjects(v.projects) }),
    ...(v.workflows === undefined ? {} : { workflows: decodeWorkflows(v.workflows) }),
    ...(v.projectShares === undefined
      ? {}
      : { projectShares: decodeProjectShares(v.projectShares) }),
    ...(v.projectAsks === undefined ? {} : { projectAsks: decodeProjectAsks(v.projectAsks) }),
    ...(v.meetings === undefined ? {} : { meetings: decodeMeetings(v.meetings) }),
    ...(v.automations === undefined
      ? {}
      : {
          automations: distinct(
            list(v.automations, 'automations', (item) => scheduled(item, agentIds)),
            (item) => item.id,
            'automations',
          ),
        }),
  };
}

import type { MessagePlan } from './plan.js';
import type { MessageRecall } from './recall.js';
import type { AssistantState } from './assistant.js';

export interface Profile {
  name: string;
  about: string;
}
export interface Settings {
  provider: string;
  model: string;
  notifications: boolean;
  /** Language spoken when dictating, such as pl-PL. Missing means the system language. */
  dictation?: string;
}
export interface Agent {
  id: string;
  name: string;
  role: string;
  instructions: string;
}
export interface MessageStep {
  connector: string;
  connectorName: string;
  tool: string;
  status: 'ok' | 'error';
  detail: string;
}
export interface Message {
  id: string;
  role: 'user' | 'assistant';
  agentId: string;
  text: string;
  createdAt: string;
  steps?: MessageStep[];
  plan?: MessagePlan;
  recall?: MessageRecall;
}
export interface Room {
  id: string;
  title: string;
  agentIds: string[];
  messages: Message[];
  createdAt: string;
  groupId?: string;
  readAt?: string;
  muted?: boolean;
}
export interface RoomGroup {
  id: string;
  name: string;
  createdAt: string;
}
export interface Source {
  roomId: string;
  messageId: string;
}
export interface Task {
  id: string;
  title: string;
  agentId: string;
  date: string;
  time: string;
  reminderAt: string;
  done: boolean;
  source: Source | null;
  eventId?: string;
}
export interface CalendarEvent {
  id: string;
  title: string;
  date: string;
  start: string;
  end: string;
  reminderAt: string;
}
export interface Workspace {
  version: 1;
  profile: Profile;
  settings: Settings;
  agents: Agent[];
  rooms: Room[];
  tasks: Task[];
  events: CalendarEvent[];
  deliveredReminders: string[];
  issueAutomation?: IssueAutomation;
  assistant?: AssistantState;
  roomGroups?: RoomGroup[];
}
export interface Reminder {
  id: string;
  kind: 'task' | 'event';
  recordId: string;
  title: string;
  at: string;
}
export type AgendaItem = (
  | { kind: 'task'; record: Task }
  | { kind: 'event'; record: CalendarEvent }
) & {
  id: string;
  title: string;
  time: string;
};
export type TaskPatch = Partial<Omit<Task, 'id'>>;
export type EventPatch = Partial<Omit<CalendarEvent, 'id'>>;

export interface AgentInput {
  id?: string;
  name: string;
  role?: string;
  instructions?: string;
}
export interface RoomInput {
  id?: string;
  title?: string;
  agentIds: string[];
  createdAt?: string | Date;
}
export interface MessageInput {
  id?: string;
  role: Message['role'];
  agentId?: string;
  text: string;
  createdAt?: string | Date;
  steps?: MessageStep[];
}
export type TaskInput = TaskPatch & { id?: string; title: string };
export type EventInput = EventPatch & {
  id?: string;
  title: string;
  date: string;
  start: string;
  end: string;
};
export interface RuleSource {
  id: string;
  name: string;
  kind: string;
  provider: string;
}
export interface ReceivedEvent {
  id: string;
  sourceId: string;
  deliveryId: string;
  type: string;
  action: string;
  receivedAt: string;
  repository: string;
  summary: string;
}
export interface IssueRuleConfig {
  sourceId: string;
  agentId: string;
}
export interface IssueRule extends IssueRuleConfig {
  enabled: boolean;
  sourceName: string;
  since: string;
  atActivation: string[];
}
export interface TaskEvidence {
  taskId: string;
  sourceId: string;
  deliveryId: string;
  receivedAt: string;
  repository: string;
  summary: string;
  type: 'issues';
  action: 'opened';
}
export interface IssueAutomation {
  rule: IssueRule;
  receipts: TaskEvidence[];
}

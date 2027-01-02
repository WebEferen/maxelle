import type { DeletedDocument, DocumentActs, WorkDocument } from './documents.js';
import type { Project } from './projects.js';
import type { ProjectAsk, ProjectShare } from './project-share.js';
import type { Workflow } from './workflows.js';
import type { MessageSource } from './knowledge.js';
import type { Place, PlaceLink } from './places.js';
import type { Meeting, MessageMeeting } from './meetings.js';
import type { ChatMention, ChatRef, MessagePost, MessageRead } from './chat-mentions.js';
import type { Proactive } from './proactive.js';
import type { FileAsk } from './file-asks.js';
import type { MindSnapshot } from './mind.js';
import type { MindAsk } from './mind-share.js';
import type { MessageAct } from './act-offer.js';
import type { Decision } from './decisions.js';
import type { TaskQuestion } from './questions.js';
import type { LiveGrant } from './live.js';
import type { MessageConnect } from './connect-offer.js';
import type { MessageNearby } from './nearby-offer.js';
import type { MessagePermit } from './permit-offer.js';
import type { MessageProvider } from './provider-offer.js';
import type { DeviceServices } from './services.js';
import type { MessageAutomation } from './automation-offer.js';
import type { Block } from './flow.js';
import type { MessagePlan } from './plan.js';
import type { ChecklistItem } from './checklist.js';
import type { TeamRun } from './team.js';
import type { FolderAsk } from './folder-offer.js';
import type { MessageControl } from './control.js';
import type { MessageFile } from './files.js';
import type { MessageRecall } from './recall.js';
import type { MessageMemory } from './learning.js';
import type { MessageWork } from './work.js';
import type { AuditEntry } from './audit.js';
import type { AssistantState } from './assistant.js';

export interface Profile {
  name: string;
  about: string;
}
/** How long a model may think. Missing means the provider decides. */
export const efforts = ['minimal', 'low', 'medium', 'high'] as const;
export type Effort = (typeof efforts)[number];
export interface Settings {
  provider: string;
  model: string;
  notifications: boolean;
  /** Language spoken when dictating, such as pl-PL. Missing means the system language. */
  dictation?: string;
  effort?: Effort;
}
export interface ModelChoice {
  provider: string;
  model: string;
  effort?: Effort;
}
export interface Agent {
  id: string;
  name: string;
  role: string;
  instructions: string;
  /** Missing means the default from the settings. */
  model?: ModelChoice;
}
export interface MessageStep {
  connector: string;
  connectorName: string;
  tool: string;
  status: 'ok' | 'error';
  detail: string;
}
/** A question from the phone that a computer of the same person answers. */
export interface MessageAsk {
  state: 'waiting' | 'working' | 'failed';
  agentIds: string[];
  at: string;
  by?: Device;
  error?: string;
  /** A change to this document. Only a computer that holds it takes it. */
  document?: string;
  /** Only a computer of the person can do it. Maxelle in the cloud leaves it alone. */
  computer?: true;
  /** An integration it needs. Only a computer that has it takes it. */
  service?: string;
  /** Signed by the phone, so a computer that lets it take control may start at once. */
  go?: Decision;
}
/**
 * The words of another assistant. They stay out of `text`, so no agent, tool, memory or offer
 * of Maxelle ever reads them. Only the screen does.
 */
export interface OutsideReply {
  from: string;
  text: string;
}
export interface Message {
  id: string;
  role: 'user' | 'assistant';
  agentId: string;
  text: string;
  createdAt: string;
  outside?: OutsideReply;
  steps?: MessageStep[];
  plan?: MessagePlan;
  recall?: MessageRecall;
  control?: MessageControl;
  memory?: MessageMemory;
  automation?: MessageAutomation;
  connect?: MessageConnect;
  nearby?: MessageNearby;
  permit?: MessagePermit;
  provider?: MessageProvider;
  meeting?: MessageMeeting;
  folder?: FolderAsk;
  act?: MessageAct;
  files?: MessageFile[];
  work?: MessageWork;
  /** Parts of documents the reply was given. */
  sources?: MessageSource[];
  /** Chats and groups the person named with "#". */
  mentions?: ChatMention[];
  /** Other chats the reply was given. */
  read?: MessageRead;
  post?: MessagePost;
  /** Sent here from another chat. */
  from?: ChatRef;
  /** Written by a schedule, not by the person. */
  automated?: boolean;
  ask?: MessageAsk;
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
  pinned?: boolean;
  list?: ChecklistItem[];
  team?: TeamRun;
  /** The team run another device asked to stop. */
  teamStopped?: string;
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
  /** Where the meeting happens, when it is a Meet, Zoom or Teams one. */
  link?: string;
}
export type CalendarService = 'apple-calendar' | 'google-calendar';
/** An event of a connected calendar. Its own app looks after it, so it is only shown. */
export interface OutsideEvent {
  id: string;
  title: string;
  date: string;
  start: string;
  end: string;
  allDay?: true;
  calendar: string;
  place?: string;
  link?: string;
}
/** What one computer last read from one service. */
export interface OutsideAgenda {
  id: string;
  device: { id: string; name: string };
  service: CalendarService;
  at: string;
  events: OutsideEvent[];
  /** This computer adds new events to this calendar by itself. */
  adds?: true;
}
export type GoesService = 'apple' | 'google';
/** A copy of an event in an outside calendar. Only the device that made it changes or removes it. */
export interface GoesCopy {
  by: string;
  /** What was written, to see whether the event changed since. */
  was: string;
  /** Google's id of the event, where the computer made it. */
  ref?: string;
}
/**
 * Where an event of Maxelle goes. It is its own record, so that an app that does not know it leaves
 * it alone. Without a mark for Apple the switch of the device decides.
 */
export interface EventGoes {
  id: string;
  at: string;
  apple?: boolean;
  google?: boolean;
  appleCopy?: GoesCopy;
  googleCopy?: GoesCopy;
}
/** The calendar switches of this device. They do not travel to other ones. */
export interface CalendarSwitches {
  apple?: true;
  write?: true;
  google?: true;
  /** New events made on this device also go to Google Calendar. */
  toGoogle?: true;
  /** Under which this device puts what it reads. */
  device?: string;
}
export interface Workspace {
  version: 1;
  profile: Profile;
  settings: Settings;
  agents: Agent[];
  rooms: Room[];
  tasks: Task[];
  events: CalendarEvent[];
  places?: Place[];
  placeLinks?: PlaceLink[];
  outside?: OutsideAgenda[];
  /** The integrations of each computer by name, for a phone. */
  services?: DeviceServices[];
  goes?: EventGoes[];
  calendars?: CalendarSwitches;
  deliveredReminders: string[];
  issueAutomation?: IssueAutomation;
  assistant?: AssistantState;
  /** Offers made, the answers to them and what is still open. */
  proactive?: Proactive;
  roomGroups?: RoomGroup[];
  automations?: Automation[];
  /** What agents did on this computer. It does not travel to other ones. */
  audit?: AuditEntry[];
  /** What each computer knows about the person, for devices that learn nothing themselves. */
  minds?: MindSnapshot[];
  mindAsks?: MindAsk[];
  /** Answers a phone gave, for a computer to carry out. */
  decisions?: Decision[];
  /** Asked by tasks that run right now. */
  questions?: TaskQuestion[];
  live?: LiveGrant[];
  /** Files other devices want from the computer that holds them. */
  fileAsks?: FileAsk[];
  /** Documents on this computer. They have their own sync and do not travel with the rest. */
  documents?: WorkDocument[];
  deletedDocuments?: DeletedDocument[];
  documentSync?: DocumentActs;
  /** Projects of Code. */
  projects?: Project[];
  workflows?: Workflow[];
  projectShares?: ProjectShare[];
  projectAsks?: ProjectAsk[];
  /** Notes of meetings. They do not travel to other computers, their transcripts never do. */
  meetings?: Meeting[];
}
/** An instruction one agent gets at a set time while the app is open. */
/** A computer of the person. */
export interface Device {
  id: string;
  name: string;
}
export interface Automation {
  id: string;
  title: string;
  agentId: string;
  instruction: string;
  /** Chats the person named in the instruction. */
  mentions?: ChatMention[];
  /** 0 is Sunday, as in Date. */
  days: number[];
  time: string;
  /** Needs something from the web. The model searches first, a browser opens only if that fails. */
  web?: boolean;
  /** The person wants it done in a browser from the start. */
  browser?: boolean;
  enabled: boolean;
  roomId: string;
  /** Local day of the last scheduled run. */
  lastRun: string;
  /** Runs planned before this moment are skipped. */
  since: string;
  /** Synced to every device, done by this one. Nothing means the first computer that sees it. */
  runsOn?: Device;
  /** Built from blocks. No days then means it runs only when the person runs it. */
  flow?: Block[];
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
  model?: ModelChoice;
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
  automated?: boolean;
  steps?: MessageStep[];
  files?: MessageFile[];
  work?: MessageWork;
  outside?: OutsideReply;
  sources?: MessageSource[];
  mentions?: ChatMention[];
  read?: MessageRead | undefined;
  from?: ChatRef;
  nearby?: MessageNearby | undefined;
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

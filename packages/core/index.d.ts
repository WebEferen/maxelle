export interface Profile {
  name: string;
  about: string;
}
export interface Settings {
  provider: string;
  model: string;
  notifications: boolean;
}
export interface Agent {
  id: string;
  name: string;
  role: string;
  instructions: string;
}
export interface Message {
  id: string;
  role: 'user' | 'assistant';
  agentId: string;
  text: string;
  createdAt: string;
}
export interface Room {
  id: string;
  title: string;
  agentIds: string[];
  messages: Message[];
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
}
export interface Reminder {
  id: string;
  kind: 'task' | 'event';
  recordId: string;
  title: string;
  at: string;
}
type AgendaItem = { kind: 'task'; record: Task } | { kind: 'event'; record: CalendarEvent };
type TaskPatch = Partial<Omit<Task, 'id'>>;
type EventPatch = Partial<Omit<CalendarEvent, 'id'>>;
export function newId(): string;
export function createWorkspace(): Workspace;
export function setProfile(state: Workspace, patch: Partial<Profile>): Workspace;
export function setSettings(state: Workspace, patch: Partial<Settings>): Workspace;
export function addAgent(
  state: Workspace,
  input: { id?: string; name: string; role?: string; instructions?: string },
): Workspace;
export function createRoom(
  state: Workspace,
  input: { id?: string; title?: string; agentIds: string[]; createdAt?: string | Date },
): Workspace;
export function inviteAgents(state: Workspace, roomId: string, agentIds: string[]): Workspace;
export function addMessage(
  state: Workspace,
  roomId: string,
  input: { id?: string; role: Message['role']; agentId?: string; text: string; createdAt?: string | Date },
): Workspace;
export function addTask(state: Workspace, input: TaskPatch & { id?: string; title: string }): Workspace;
export function updateTask(state: Workspace, id: string, patch: TaskPatch): Workspace;
export function removeTask(state: Workspace, id: string): Workspace;
export function addEvent(
  state: Workspace,
  input: EventPatch & { id?: string; title: string; date: string; start: string; end: string },
): Workspace;
export function updateEvent(state: Workspace, id: string, patch: EventPatch): Workspace;
export function removeEvent(state: Workspace, id: string): Workspace;
export function agendaForDay(
  state: Workspace,
  date: string,
): (AgendaItem & { id: string; title: string; time: string })[];
export function dueReminders(state: Workspace, now?: string | Date): Reminder[];
export function markReminderDelivered(state: Workspace, id: string): Workspace;

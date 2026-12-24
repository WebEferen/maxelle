/** What the screen sees of projects, chats and tasks. Nothing here is part of the synced workspace. */
export type CodeChatState =
  | 'idle'
  /** Waits for one of the chats that work to finish. */
  | 'queued'
  | 'running'
  | 'waiting'
  | 'paused'
  | 'review'
  | 'done'
  | 'stopped'
  | 'failed'
  | 'interrupted';

export interface CodeChatSummary {
  id: string;
  title: string;
  state: CodeChatState;
  updatedAt: string;
}
export type CodeTodoState = 'todo' | 'working' | 'waiting' | 'review' | 'done';
export interface CodeTodo {
  id: string;
  title: string;
  details: string;
  state: CodeTodoState;
  /** The chat that works on it. */
  chat?: string;
}
export interface CodeProject {
  id: string;
  name: string;
  path: string;
  /** The path with the home folder as `~`. */
  shortPath: string;
  branch: string;
  /** Where its last new chat ran. */
  where: CodePlace;
  /** The person agreed that its files go to their cloud computer. */
  cloud: boolean;
  /** Model providers the person agreed to send parts of this project to. */
  providers: string[];
  /** Commands allowed for this project without asking. */
  rules: string[];
  /** The agent a new chat starts with. Empty for the first one. */
  agent: string;
  /** Given to the agent in every chat of this project. */
  instructions: string;
  /** Newest first. */
  chats: CodeChatSummary[];
  tasks: CodeTodo[];
}
export interface CodeProcess {
  id: string;
  chat: string;
  project: string;
  name: string;
  command: string;
  state: 'running' | 'exited';
  code?: number;
  /** Ended because someone asked, not by itself. */
  stopped?: boolean;
  startedAt: string;
  /** A local address it printed. */
  url?: string;
  output: string;
  /** It serves a page inside the cloud computer, which cannot be shown here. */
  elsewhere?: boolean;
}
/** What the overview of a project shows about its folder. */
export interface CodeFolder {
  scripts: string[];
  /** Absent where the folder is not a git repository. */
  uncommitted?: number;
  commit?: { subject: string; at: string };
}
/** What a first upload of a project takes to the cloud computer. */
export interface CodeCloudOutline {
  files: number;
  bytes: number;
  /** Left out because they may hold secrets, or are too large. */
  secrets: string[];
  large: string[];
  links: number;
}
export type CodePlace = 'here' | 'cloud';
export interface CodeState {
  /** Commands run inside a sandbox on this system. */
  sandboxed: boolean;
  /** The cloud computer, where the app has one. */
  cloud?: { state: 'off' | 'starting' | 'on'; secondsLeft: number };
  projects: CodeProject[];
  processes: CodeProcess[];
}
export interface CodeAsk {
  id: string;
  kind: 'command' | 'stall';
  text: string;
  command?: string;
  /** May be allowed for the whole project. */
  remember?: boolean;
}
export interface CodeChange {
  path: string;
  kind: 'added' | 'modified' | 'deleted';
  added: number;
  removed: number;
  binary: boolean;
  /** `conflict`: the person's file is no longer what the copy started from. */
  state: 'pending' | 'conflict' | 'accepted';
  canUndo: boolean;
}
export interface CodeCheck {
  round: number;
  ok: boolean;
  code: number;
  output: string;
}
export interface CodeFile {
  id: string;
  name: string;
  size: number;
}
export interface CodeMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  at: string;
  /** Name of the agent that wrote it. */
  agent?: string;
  files?: CodeFile[];
  steps?: string[];
  plan?: string[];
  /** What the copy leaves out. */
  notes?: string[];
  check?: CodeCheck;
}
/** "Work until done": rounds until the check command passes. */
export interface CodeGoal {
  check: string;
  done: string;
  rounds: number;
  minutes: number;
  round: number;
  maxRounds: number;
}
export interface CodeChat extends CodeChatSummary {
  project: string;
  /** Where its commands run. */
  where: CodePlace;
  /** Set for a chat that only runs a script of the project. */
  script?: string;
  /** Id of the agent it was last sent to. */
  agent: string;
  /** Why it is not running. */
  reason: string;
  goal?: CodeGoal;
  /** The newest ones. A very long chat leaves its start out. */
  messages: CodeMessage[];
  ask?: CodeAsk;
  changes: CodeChange[];
  processes: CodeProcess[];
}
/** A reply while it is being written. */
export interface CodeDraft {
  text: string;
  thought: string;
}
export interface CodeDiffLine {
  /** `gap`: unchanged lines that are left out. */
  kind: 'same' | 'added' | 'removed' | 'gap';
  text: string;
}
export interface CodeDiff {
  path: string;
  binary: boolean;
  truncated: boolean;
  lines: CodeDiffLine[];
}

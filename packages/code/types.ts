/** What the screen sees of projects and tasks. Nothing here is part of the synced workspace. */
export type CodeTaskState =
  | 'running'
  | 'waiting'
  | 'paused'
  | 'review'
  | 'done'
  | 'stopped'
  | 'failed'
  | 'interrupted';

export interface CodeTaskSummary {
  id: string;
  title: string;
  state: CodeTaskState;
  round: number;
  maxRounds: number;
  updatedAt: string;
}
export interface CodeProject {
  id: string;
  name: string;
  path: string;
  /** Model providers the person agreed to send parts of this project to. */
  providers: string[];
  /** Commands allowed for this project without asking. */
  rules: string[];
  tasks: CodeTaskSummary[];
}
export interface CodeProcess {
  id: string;
  task: string;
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
}
export interface CodeState {
  /** Commands run inside a sandbox on this system. */
  sandboxed: boolean;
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
export interface CodeTask extends CodeTaskSummary {
  project: string;
  projectName: string;
  goal: string;
  done: string;
  check: string;
  agent: string;
  plan: string[];
  steps: string[];
  /** Why it is not running. */
  reason: string;
  /** What the agent said last. */
  text: string;
  lastCheck?: CodeCheck;
  ask?: CodeAsk;
  notes: string[];
  changes: CodeChange[];
  processes: CodeProcess[];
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

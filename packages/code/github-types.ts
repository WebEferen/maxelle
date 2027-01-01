/** What `/v1/code/*` answers. Shared by the runtime and the window. */
export interface CodeSetup {
  git: { found: boolean; version: string };
  gh: {
    found: boolean;
    version: string;
    /** The signed-in GitHub account. Empty when nobody is. */
    account: string;
    /** gh keeps its sign-in in a plain file, because it found no credential store. */
    plain: boolean;
  };
  /** Homebrew is here, so gh can be installed with one click. */
  brew: boolean;
  /** The account of the token kept in the vault. Empty without one. */
  token: string;
  /** What reaches GitHub now: gh when it is signed in, or else the token. */
  using: '' | 'gh' | 'token';
  installing: boolean;
  /** GitHub waits for this code at `url`. */
  login?: { code: string; url: string };
  /** Why the last install or sign-in ended without success. */
  problem?: string;
}

/** Where a project is on this computer. */
export interface ProjectPlace {
  project: string;
  path: string;
  /** False when the folder was moved or deleted. */
  there: boolean;
  /** `owner/name` of its GitHub remote. Empty without one. */
  repo: string;
  /** Its main branch. */
  branch: string;
}

export interface RepoChoice {
  repo: string;
  private: boolean;
  about: string;
  pushedAt: string;
}

export interface ProjectIssue {
  number: number;
  title: string;
  author: string;
  labels: string[];
  comments: number;
  updatedAt: string;
}
export interface ProjectPull {
  number: number;
  title: string;
  author: string;
  draft: boolean;
  branch: string;
  base: string;
  /** From a copy of the repository that belongs to somebody else. */
  fork: boolean;
  updatedAt: string;
}
export interface ProjectRunInfo {
  id: number;
  name: string;
  branch: string;
  state: 'waiting' | 'running' | 'passed' | 'failed' | 'other';
  updatedAt: string;
}
/** The newest open issues and pull requests, and the newest runs of GitHub Actions. */
export interface ProjectBoard {
  issues: ProjectIssue[];
  pulls: ProjectPull[];
  runs: ProjectRunInfo[];
  /** There are more open ones than these. */
  more: { issues: boolean; pulls: boolean };
  /** When GitHub last confirmed it. */
  at: string;
  /** Why it could not be refreshed. What was read before is still here. */
  problem?: string;
}

/** One issue or pull request in full, for reading. Everything in it was written by other people. */
export interface ProjectItem {
  kind: 'issue' | 'pull';
  number: number;
  title: string;
  author: string;
  state: string;
  body: string;
  comments: { author: string; at: string; body: string }[];
  /** Older comments were left out. */
  cut: boolean;
}

export type CheckState = ProjectRunInfo['state'];
export interface PullFile {
  path: string;
  /** Its name before, when it was moved. */
  from: string;
  kind: 'added' | 'modified' | 'deleted' | 'renamed';
  added: number;
  removed: number;
  /** As GitHub writes it. Empty for a binary file and one that is too long to show. */
  patch: string;
}
export type PullVerdict = 'comment' | 'approve' | 'changes';
export interface PullRemark {
  path: string;
  line: number;
  /** `old` is a line that the change takes away. */
  side: 'new' | 'old';
  text: string;
}
/** A pull request as it was at one commit. What is done to it names that commit. */
export interface ProjectPullView {
  head: string;
  branch: string;
  base: string;
  draft: boolean;
  fork: boolean;
  /** Opened by the account that is connected here, which GitHub lets only comment on it. */
  own: boolean;
  /** `unknown` while GitHub is still working it out. */
  merge: 'ready' | 'conflict' | 'blocked' | 'unknown';
  /** The ways of merging that the repository allows, the usual one first. */
  ways: MergeWay[];
  mayWrite: boolean;
  checks: { name: string; state: CheckState }[];
  files: PullFile[];
  /** There are more files than GitHub shows. */
  more: boolean;
  reviews: { author: string; at: string; verdict: PullVerdict | 'other'; body: string }[];
  remarks: { author: string; at: string; path: string; line: number; body: string }[];
  /** The conversation here that made it. Empty when none did. */
  room: string;
}
export type MergeWay = 'squash' | 'merge' | 'rebase';
/** What an agent that read a pull request says about it. */
export interface PullReading {
  by: string;
  head: string;
  summary: string;
  findings: ReviewFinding[];
  unread: number;
}

/** One file a session changed, compared with the commit it began from. */
export interface WorkFile {
  path: string;
  kind: 'added' | 'modified' | 'deleted';
  added: number;
  removed: number;
  binary: boolean;
  /** It looks like it holds a key or a password. */
  secret: boolean;
  /** It changes what GitHub Actions runs. */
  workflow: boolean;
}
export interface ReviewFinding {
  path: string;
  /** In the new file. 0 when it is about the whole file. */
  line: number;
  text: string;
}
export interface WorkReview {
  /** The name of the agent that read the changes. */
  by: string;
  findings: ReviewFinding[];
  /** Files it was not shown: binary, too long, or they may hold a secret. */
  unread: number;
}
/** What a session of a project made, and where it went. */
export interface SessionWork {
  /** False for a conversation that works in the person's own folder, as a local project does. */
  separate: boolean;
  /** The branch the work goes into. */
  base: string;
  /** Its own branch on GitHub. Empty until something was sent. */
  branch: string;
  files: WorkFile[];
  /** Names exactly these changes. Sending asks for it, so only what was seen goes out. */
  stamp: string;
  /** Something changed since the last time it was sent. */
  unsent: boolean;
  /** What the replies here took, for the person to see. Tokens are 0 when no provider counted. */
  used: { replies: number; seconds: number; tokens: number };
  /** What another agent said about exactly these changes. */
  review?: WorkReview;
  /** What the agent suggests. Shown to the person and editable. */
  proposal: { title: string; body: string };
  pull?: { number: number; url: string; state: 'open' | 'draft' | 'merged' | 'closed' };
}

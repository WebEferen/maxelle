/** A change in a copy of a folder, and how it reads. */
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

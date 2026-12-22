import type { Workspace } from '@maxelle/core';
import type { Assistant } from './assistant.js';
import type { DialogContext, Page } from './types.js';
import { titleBlock } from './view-helpers.js';

export interface ActivityContext extends DialogContext {
  assistant: Assistant;
  getState(): Workspace;
  commit(reduce: (state: Workspace) => Workspace): Promise<void>;
  go(page: Page): void;
  openRoom(id: string): void;
  editRecord(kind: 'task' | 'event', id: string): void;
}

export function activityView(_state: Workspace, _assistant: Assistant): string {
  return '<section class="page studio-page">' + titleBlock('Activity') + '</section>';
}
export async function activityAction(_action: string, _id: string, _ctx: ActivityContext) {}
export async function activitySubmit(_form: HTMLFormElement, _ctx: ActivityContext) {}

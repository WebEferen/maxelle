import type { ServiceQuestion } from './views/act-card.js';
import type { Source, Workspace } from '@maxelle/core';
import type { LiveControl } from './control.js';
import type { ConnectProgress } from './connects.js';
import type { Look } from './files.js';
import type { SocialPost } from '@maxelle/integrations/social-types';

export const routes = [
  'home',
  'team',
  'activity',
  'chats',
  'documents',
  'code',
  'calendar',
  'tasks',
  'automations',
  'integrations',
  'settings',
] as const;
export type NavigationPage = (typeof routes)[number];
export type Page = NavigationPage | 'room' | 'memory' | 'log' | 'mind';
export type CalendarViewMode = 'day' | 'week';
export interface UIState {
  native: boolean;
  page: Page;
  roomId: string;
  selected: string;
  /** The agent shown on Team. */
  crew: string;
  speaker: string;
  day: string;
  calendarView: CalendarViewMode;
  showDone: boolean;
  drafts: Map<string, string>;
  /** How many conversations the list shows. */
  listed?: number;
  /** The first message shown of a conversation. Earlier ones come when scrolling up. */
  since?: Map<string, number>;
  busy: Map<string, string>;
  /** Draft ids of replies of other assistants that are still coming. */
  stoppable: Map<string, string>;
  errors: Map<string, string>;
  /** What a service itself asks before it does an approved act, by message. */
  questions: Map<string, ServiceQuestion>;
  /** Code tasks "#" can name. */
  codeTasks?(): readonly { id: string; title: string; updatedAt: string }[];
  /** Chats kept on this computer that a reply here is waiting to be allowed to send. */
  toShare?(roomId: string): { messageId: string; titles: string[] } | undefined;
  control?: { of(roomId: string): LiveControl | undefined };
  connects?: { of(messageId: string): ConnectProgress | undefined };
  /** What became of posts on X. */
  social?: { post(messageId: string): SocialPost | undefined };
  look?(fileId: string): Look | undefined;
  tray?(roomId: string): string;
  hasKey: boolean;
  hasGeminiKey?: boolean;
  /** The Code tab is on. */
  codeOn?: () => boolean;
  /** There is a cloud computer to open. */
  remote?: () => boolean;
  source: Source | null;
}
export interface DialogContext {
  native: boolean;
  modal(title: string, body: string): void;
  close(): void;
  notice(message: string, openId?: undefined, kind?: 'info' | 'error'): void;
  render(): void;
}
export interface IntegrationContext extends DialogContext {
  state: Workspace;
  getState(): Workspace;
  commit(reduce: (state: Workspace) => Workspace): Promise<void>;
  go(page: Page): void;
  checkReminders(): Promise<void>;
  refreshPlanner(): void;
}
export interface VoiceContext extends DialogContext {
  /** Chosen in Settings, empty for the system language. */
  language: string;
  hasKey: boolean;
  announce(message: string): void;
}
export function isNavigationPage(value: string): value is NavigationPage {
  return routes.some((route) => route === value);
}

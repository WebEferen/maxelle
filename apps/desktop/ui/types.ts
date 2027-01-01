import type { Queued } from './message-queue.js';
import type { FolderChats } from './folders.js';
import type { ProjectWork } from './project-work.js';
import type { Source, Workspace } from '@maxelle/core';
import type { LiveControl } from './control.js';
import type { ConnectProgress } from './connects.js';
import type { ProviderOffers } from './provider-offers.js';
import type { Look } from './files.js';
import type { PermitState } from './views/permit-card.js';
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
export interface Writer {
  /** The draft of this reply. */
  key: string;
  agentId: string;
}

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
  /** Everyone writing in a conversation now, when a team works on several parts. */
  writing: Map<string, readonly Writer[]>;
  /** Draft ids of replies of other assistants that are still coming. */
  stoppable: Map<string, AbortController>;
  /** Chats that go on without a click for each step. */
  autoChats?: ReadonlySet<string>;
  queued?: (roomId: string) => readonly Queued[];
  errors: Map<string, string>;
  permits?: PermitState;
  /** Chats kept on this computer that a reply here is waiting to be allowed to send. */
  toShare?(roomId: string): { messageId: string; titles: string[] } | undefined;
  control?: { of(roomId: string): LiveControl | undefined };
  /** The question before a model gets visited places. */
  visits?: { card(messageId: string): string };
  folders?: FolderChats;
  /** What conversations of projects made in their own copies. */
  work?: ProjectWork;
  /** What a workflow asks in this conversation. */
  asks?: (roomId: string) => string;
  /** Finished task lists the person opened. */
  openLists?: Set<string>;
  connects?: { of(messageId: string): ConnectProgress | undefined };
  /** Providers and local models added from a chat. */
  offers?: ProviderOffers;
  /** What became of posts on X. */
  social?: { post(messageId: string): SocialPost | undefined };
  look?(fileId: string): Look | undefined;
  tray?(roomId: string): string;
  hasKey: boolean;
  hasGeminiKey?: boolean;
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

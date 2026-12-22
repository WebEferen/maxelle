import type { Source, Workspace } from '@maxelle/core';
import type { LiveControl } from './control.js';
import type { ConnectProgress } from './connects.js';

export const routes = [
  'home',
  'team',
  'activity',
  'chats',
  'calendar',
  'tasks',
  'automations',
  'integrations',
  'settings',
] as const;
export type NavigationPage = (typeof routes)[number];
export type Page = NavigationPage | 'room' | 'memory';
export type CalendarViewMode = 'day' | 'week';
export interface UIState {
  native: boolean;
  page: Page;
  roomId: string;
  selected: string;
  speaker: string;
  day: string;
  calendarView: CalendarViewMode;
  showDone: boolean;
  drafts: Map<string, string>;
  busy: Map<string, string>;
  errors: Map<string, string>;
  tools?: Map<string, string>;
  control?: { of(roomId: string): LiveControl | undefined };
  connects?: { of(messageId: string): ConnectProgress | undefined };
  hasKey: boolean;
  source: Source | null;
}
export interface DialogContext {
  native: boolean;
  modal(title: string, body: string): void;
  close(): void;
  notice(message: string): void;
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

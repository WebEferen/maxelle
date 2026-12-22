import { parseSteps, parseWorkspace, type MessageStep, type Workspace } from '@maxelle/core';
import type { ModelTurn } from '@maxelle/providers/registry';

interface HostApi {
  core?: { invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
  event?: {
    listen?: (name: string, handler: (event: { payload?: unknown }) => void) => Promise<unknown>;
  };
}
declare global {
  var __TAURI__: HostApi | undefined;
}

export interface SavedWorkspace {
  revision: number;
  workspace: Workspace | null;
}
export interface Revision {
  revision: number;
}
export interface NotificationContent {
  reminderId: string;
  title: string;
  body: string;
}
export type NotificationState = 'granted' | 'denied' | 'prompt';
export type IntegrationMethod = 'GET' | 'POST' | 'DELETE';

const invoke = globalThis.__TAURI__?.core?.invoke;
export const native = typeof invoke === 'function';
let connection: Promise<IDBDatabase> | undefined;
let notificationOpened: (reminderId: string) => void = () => {};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function integer(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min;
}

function unexpected(command: string): never {
  throw new Error(`The desktop host returned invalid data for ${command}.`);
}

function revision(value: unknown): Revision {
  if (!record(value) || !integer(value.revision, 0)) return unexpected('workspace revision');
  return { revision: value.revision };
}

function workspaceSnapshot(value: unknown): SavedWorkspace {
  if (!record(value) || !('workspace' in value)) return unexpected('workspace');
  return {
    ...revision(value),
    workspace: value.workspace === null ? null : parseWorkspace(value.workspace),
  };
}

async function call(command: string, args?: Record<string, unknown>): Promise<unknown> {
  if (!invoke) throw new Error('This feature needs the Maxelle desktop application.');
  return invoke(command, args);
}

async function callVoid(command: string, args?: Record<string, unknown>): Promise<void> {
  const result = await call(command, args);
  if (result !== null && result !== undefined) unexpected(command);
}

function previewDatabase(): Promise<IDBDatabase> {
  if (connection) return connection;
  connection = new Promise<IDBDatabase>((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(new Error('Local storage is unavailable. Open Maxelle in its desktop application.'));
      return;
    }
    const request = indexedDB.open('maxelle-desktop-preview', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('workspace');
      request.result.createObjectStore('receipts');
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        connection = undefined;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch((error: unknown) => {
    connection = undefined;
    throw error;
  });
  return connection;
}

type Perform<T> = (
  store: IDBObjectStore,
  finish: (value: T) => void,
  fail: (error: unknown) => void,
) => void;

async function transact<T>(
  storeName: string,
  mode: IDBTransactionMode,
  perform: Perform<T>,
): Promise<T> {
  const db = await previewDatabase();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    let completed: { value: T } | undefined;
    let failure: unknown;
    const finish = (value: T) => {
      completed = { value };
    };
    const fail = (error: unknown) => {
      failure = error;
      tx.abort();
    };
    tx.oncomplete = () => {
      if (completed) resolve(completed.value);
      else reject(new Error('The local storage transaction returned no result.'));
    };
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('The save was interrupted.'));
    perform(tx.objectStore(storeName), finish, fail);
  });
}

export async function loadWorkspace(): Promise<SavedWorkspace> {
  if (native) return workspaceSnapshot(await call('load_workspace'));
  const stored: unknown = await transact<unknown>('workspace', 'readonly', (store, finish) => {
    const request: IDBRequest<unknown> = store.get('main');
    request.onsuccess = () => finish(request.result);
  });
  return stored === undefined ? { revision: 0, workspace: null } : workspaceSnapshot(stored);
}

export async function saveWorkspace(
  workspace: Workspace,
  expectedRevision: number,
): Promise<Revision> {
  if (!integer(expectedRevision, 0)) throw new Error('Invalid expected workspace revision.');
  if (native) return revision(await call('save_workspace', { expectedRevision, workspace }));
  return transact<Revision>('workspace', 'readwrite', (store, finish, fail) => {
    const request: IDBRequest<unknown> = store.get('main');
    request.onsuccess = () => {
      try {
        const previous = request.result === undefined ? 0 : revision(request.result).revision;
        if (previous !== expectedRevision) {
          fail(new Error('revision_conflict'));
          return;
        }
        const next = { revision: previous + 1 };
        store.put({ ...next, workspace }, 'main');
        finish(next);
      } catch (error) {
        fail(error);
      }
    };
  });
}

export async function providerStatus(): Promise<{ hasKey: boolean }> {
  if (!native) return { hasKey: false };
  const value = await call('provider_status');
  if (!record(value) || typeof value.hasKey !== 'boolean') return unexpected('provider_status');
  return { hasKey: value.hasKey };
}

export const setApiKey = (key: string): Promise<void> => callVoid('set_api_key', { key });
export const forgetApiKey = (): Promise<void> => callVoid('forget_api_key');

export async function assist({
  provider,
  model,
  messages,
}: ModelTurn): Promise<{ text: string; steps: MessageStep[] }> {
  const value = await integrationRequest('POST', '/v1/assist', { provider, model, messages });
  if (!record(value) || typeof value.text !== 'string' || !value.text.trim())
    return unexpected('model reply');
  return { text: value.text, steps: parseSteps(value.steps) };
}

export async function connectedToolNames(): Promise<string[]> {
  const value = await integrationRequest('GET', '/v1/integrations');
  if (!record(value) || !Array.isArray(value.integrations)) return unexpected('integrations');
  return value.integrations.flatMap((entry: unknown) =>
    record(entry) && entry.kind === 'mcp' && typeof entry.name === 'string' ? [entry.name] : [],
  );
}

/** Always uses the local Ollama adapter, which refuses cloud models. */
export async function localReply(model: string, messages: ModelTurn['messages']): Promise<string> {
  const value = await integrationRequest('POST', '/v1/models/reply', {
    provider: 'ollama',
    model,
    messages,
  });
  if (!record(value) || typeof value.text !== 'string') return unexpected('local model reply');
  return value.text;
}

export async function requestNotifications(): Promise<NotificationState> {
  if (native) {
    const result = await call('request_notifications');
    if (result === 'denied' || result === 'granted' || result === 'prompt') return result;
    return unexpected('request_notifications');
  }
  if (!('Notification' in globalThis)) return 'denied';
  const permission = await Notification.requestPermission();
  return permission === 'default' ? 'prompt' : permission;
}

export async function notifyReminder({
  reminderId,
  title,
  body,
}: NotificationContent): Promise<boolean> {
  if (native) {
    const value = await call('notify_reminder', { reminderId, title, body });
    if (typeof value !== 'boolean') return unexpected('notify_reminder');
    return value;
  }
  if (globalThis.Notification?.permission !== 'granted')
    throw new Error('Notification permission has not been granted.');
  return transact<boolean>('receipts', 'readwrite', (store, finish, fail) => {
    const request: IDBRequest<unknown> = store.get(reminderId);
    request.onsuccess = () => {
      if (request.result === true) {
        finish(false);
        return;
      }
      try {
        const shown = new Notification(title, { body, tag: reminderId });
        shown.onclick = () => {
          globalThis.focus?.();
          notificationOpened(reminderId);
        };
        store.put(true, reminderId);
        finish(true);
      } catch (error) {
        fail(error);
      }
    };
  });
}

/** Reports a click on a notification this app showed, with the id it was delivered under. */
export async function onNotificationOpened(handler: (reminderId: string) => void): Promise<void> {
  notificationOpened = handler;
  if (!native) return;
  await globalThis.__TAURI__?.event?.listen?.('notification-opened', (event) => {
    if (typeof event.payload === 'string') handler(event.payload);
  });
}

export const integrationRequest = (
  method: IntegrationMethod,
  path: string,
  body?: unknown,
): Promise<unknown> => call('runtime_request', { method, path, body: body ?? null });

export async function voiceStart(): Promise<{ maxSeconds: number }> {
  const value = await call('voice_start');
  if (!record(value) || !integer(value.maxSeconds, 1)) return unexpected('voice_start');
  return { maxSeconds: value.maxSeconds };
}

export async function voiceStop(): Promise<{ durationMs: number }> {
  const value = await call('voice_stop');
  if (!record(value) || !integer(value.durationMs, 0)) return unexpected('voice_stop');
  return { durationMs: value.durationMs };
}

export const voiceDiscard = (): Promise<void> => callVoid('voice_discard');

export async function voiceTranscribe(): Promise<string> {
  const value = await call('voice_transcribe');
  if (typeof value !== 'string' || !value.trim()) return unexpected('voice_transcribe');
  return value;
}

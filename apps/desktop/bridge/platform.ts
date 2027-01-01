import type { DocumentPass, DocumentSyncRequest } from '../ui/document-sync.js';
import {
  decodeItems,
  decodeLines,
  efforts,
  parseSteps,
  parseWorkspace,
  wireWorkspace,
  type Device,
  type Effort,
  type MeetingLine,
  type MessageStep,
  type ChecklistItem,
  type WorkItem,
  type Workspace,
} from '@maxelle/core';
import { decodeOffer, type ActOffer, type ActTarget } from '@maxelle/core';
import {
  planOf,
  type Plan,
  billingOf,
  cloudWorkOf,
  type CloudWork,
  type Billing,
  type PaidPlan,
} from '../../../packages/sync/plan.js';
import type { ModelTurn } from '@maxelle/providers/registry';
import type { ProjectPlace } from '../../../packages/code/github-types.js';

interface HostApi {
  core?: {
    invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown>;
    convertFileSrc?: (path: string, protocol: string) => string;
  };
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
/**
 * Where a web page preview with scripts is served. Only custom schemes are used: on Windows the
 * address is an ordinary http one, and its web view would give the frame the key of the app.
 */
export function previewAddress(): string | undefined {
  const address = globalThis.__TAURI__?.core?.convertFileSrc?.('', 'maxelle-preview');
  return address?.startsWith('maxelle-preview:') ? address : undefined;
}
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
  // Written so that an earlier version of the app still opens it.
  const written = wireWorkspace(workspace);
  if (native)
    return revision(await call('save_workspace', { expectedRevision, workspace: written }));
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
        store.put({ ...next, workspace: written }, 'main');
        finish(next);
      } catch (error) {
        fail(error);
      }
    };
  });
}

/** The providers that answer with a key the person pasted. */
export type KeyProvider = 'openai' | 'gemini';

export async function providerStatus(): Promise<{ hasKey: boolean; hasGeminiKey: boolean }> {
  if (!native) return { hasKey: false, hasGeminiKey: false };
  const value = await call('provider_status');
  if (!record(value) || typeof value.hasKey !== 'boolean') return unexpected('provider_status');
  return { hasKey: value.hasKey, hasGeminiKey: value.hasGeminiKey === true };
}

export const setApiKey = (key: string, provider: KeyProvider): Promise<void> =>
  callVoid('set_api_key', { key, provider });
export const forgetApiKey = (provider: KeyProvider): Promise<void> =>
  callVoid('forget_api_key', { provider });

export async function assist(
  {
    provider,
    model,
    messages,
    effort,
    search,
    guarded,
  }: ModelTurn & { search?: boolean; guarded?: string },
  draft: string,
): Promise<{
  text: string;
  steps: MessageStep[];
  thought: string;
  thoughtSeconds: number;
  change?: ActOffer;
  /** The person stopped it, and this is what had been written. */
  stopped?: boolean;
}> {
  const value = await integrationRequest('POST', '/v1/assist', {
    draft,
    provider,
    model,
    messages,
    ...(effort ? { effort } : {}),
    ...(search ? { search } : {}),
    ...(guarded === undefined ? {} : { guarded }),
  });
  const stopped = record(value) && value.stopped === true;
  if (!record(value) || typeof value.text !== 'string' || (!stopped && !value.text.trim()))
    return unexpected('model reply');
  const change = record(value.change)
    ? decodeOffer({ ...value.change, kind: 'change', verbs: ['change'] })
    : undefined;
  return {
    ...(change ? { change } : {}),
    ...(stopped ? { stopped } : {}),
    text: value.text,
    steps: parseSteps(value.steps),
    thought: typeof value.thought === 'string' ? value.thought : '',
    thoughtSeconds: typeof value.thoughtSeconds === 'number' ? value.thoughtSeconds : 0,
  };
}

export interface Draft {
  text: string;
  thought: string;
}
/** The reply as far as the model got. Empty when it has not begun or cannot report it. */
export async function replyDraft(draft: string): Promise<Draft> {
  const value = await integrationRequest('GET', '/v1/drafts/' + draft);
  const { text, thought } = record(value) ? value : {};
  return {
    text: typeof text === 'string' ? text : '',
    thought: typeof thought === 'string' ? thought : '',
  };
}

export interface CloudAccount {
  /** `code` means another device already synced and this one needs its code. */
  state: 'off' | 'signing-in' | 'code' | 'on';
  label: string;
  error: string;
  /** Whether API keys are part of the encrypted copy. */
  keys: boolean;
  plan: Plan;
  billing?: Billing;
  /** Set while the code from an email is awaited. */
  mail?: { email: string; resendAt: number };
  /** Whether Maxelle may work in the cloud. Missing while the service does not offer it. */
  work?: CloudWork;
  /** Set when this is Maxelle in the cloud and nobody sits in front of it. */
  worker?: true;
  /** This computer, as synced automations know it. */
  device?: Device;
}
export type CloudStep =
  | 'google'
  | 'github'
  | 'cancel'
  | 'leave'
  | 'erase'
  | 'delete'
  | 'keys-on'
  | 'keys-off'
  | 'work-on'
  | 'work-off'
  | 'refresh';
export type BillingStep = 'checkout' | 'credits' | 'minutes' | 'portal';
function billingPart(value: unknown): { billing?: Billing } {
  const billing = billingOf(value);
  return billing ? { billing } : {};
}
const workPart = (value: unknown): { work?: CloudWork } => {
  const work = cloudWorkOf(value);
  return work ? { work } : {};
};
function cloudAccount(value: unknown): CloudAccount {
  if (!record(value)) return unexpected('account');
  const { state, label, error, keys, device, mail } = value;
  if (state !== 'off' && state !== 'signing-in' && state !== 'code' && state !== 'on')
    return unexpected('account');
  return {
    state,
    label: String(label ?? ''),
    error: String(error ?? ''),
    keys: keys !== false,
    plan: planOf(value.plan),
    ...billingPart(value.billing),
    ...workPart(value.work),
    ...(value.worker === true ? { worker: true as const } : {}),
    ...(record(mail)
      ? { mail: { email: String(mail.email), resendAt: Number(mail.resendAt) || 0 } }
      : {}),
    ...(record(device) ? { device: { id: String(device.id), name: String(device.name) } } : {}),
  };
}
export const cloudStatus = async (): Promise<CloudAccount> =>
  cloudAccount(await integrationRequest('GET', '/v1/account'));
/** The runtime holds this until another device says there is something new. */
export async function cloudLook(): Promise<boolean> {
  const value = await integrationRequest('POST', '/v1/account/look');
  return record(value) && value.look === true;
}
export const cloudStep = async (step: CloudStep): Promise<CloudAccount> =>
  cloudAccount(
    step === 'google' || step === 'github'
      ? await integrationRequest('POST', '/v1/account/sign-in', { provider: step })
      : await integrationRequest('POST', '/v1/account/' + step),
  );
export const cloudEmail = async (email: string): Promise<CloudAccount> =>
  cloudAccount(await integrationRequest('POST', '/v1/account/email', { email }));
export const cloudOtp = async (code: string, password: string): Promise<CloudAccount> =>
  cloudAccount(await integrationRequest('POST', '/v1/account/otp', { code, password }));
export const cloudPassword = async (email: string, password: string): Promise<CloudAccount> =>
  cloudAccount(await integrationRequest('POST', '/v1/account/password', { email, password }));
/** Opens a page of Stripe in the system browser. */
export interface BotReport {
  id: string;
  state: 'joining' | 'waiting' | 'notes' | 'ended';
  startedAt: string;
  minutes: number;
  most: number;
  why?: string;
  title?: string;
  /** Missing when another computer takes the notes. */
  lines?: MeetingLine[];
}
function botReport(value: unknown): BotReport {
  if (!record(value) || typeof value.id !== 'string' || typeof value.startedAt !== 'string')
    return unexpected('meeting of the bot');
  const state = (['joining', 'waiting', 'notes', 'ended'] as const).find((s) => s === value.state);
  const { minutes, most, why, title, lines } = value;
  if (!state || !integer(minutes, 0) || !integer(most, 0)) return unexpected('meeting of the bot');
  return {
    id: value.id,
    state,
    startedAt: value.startedAt,
    minutes,
    most,
    ...(typeof why === 'string' ? { why } : {}),
    ...(typeof title === 'string' ? { title } : {}),
    ...(Array.isArray(lines) ? { lines: decodeLines(lines) } : {}),
  };
}
export async function cloudMeeting(request: Record<string, unknown>): Promise<BotReport[]> {
  const value = await integrationRequest('POST', '/v1/account/meeting', request);
  if (!record(value) || !Array.isArray(value.meetings)) return unexpected('meeting of the bot');
  return value.meetings.map(botReport);
}
export const meetingKeep = (id: string, lines: MeetingLine[]): Promise<void> =>
  callVoid('meeting_keep', { id, lines });

export const cloudBilling = async (step: BillingStep, plan?: PaidPlan): Promise<CloudAccount> =>
  cloudAccount(await integrationRequest('POST', '/v1/account/' + step, plan ? { plan } : {}));
export const cloudEnterCode = async (code: string): Promise<CloudAccount> =>
  cloudAccount(await integrationRequest('POST', '/v1/account/code', { code }));
export async function cloudCode(): Promise<string> {
  const value = await integrationRequest('POST', '/v1/account/reveal');
  return record(value) && typeof value.code === 'string' ? value.code : '';
}
export async function cloudSync(workspace: Workspace): Promise<{
  ticket: string;
  workspace?: Workspace;
  keysChanged: boolean;
  plan: Plan;
  billing?: Billing;
  work?: CloudWork;
}> {
  const value = await integrationRequest('POST', '/v1/account/sync', { workspace });
  if (!record(value) || typeof value.ticket !== 'string') return unexpected('sync');
  return {
    ticket: value.ticket,
    keysChanged: value.keysChanged === true,
    plan: planOf(value.plan),
    ...billingPart(value.billing),
    ...workPart(value.work),
    ...(value.changed === true ? { workspace: parseWorkspace(value.workspace) } : {}),
  };
}
export async function cloudKeep(ticket: string): Promise<void> {
  await integrationRequest('POST', '/v1/account/keep', { ticket });
}

export async function documentsPass(request: DocumentSyncRequest): Promise<DocumentPass> {
  const value = await integrationRequest('POST', '/v1/account/documents', request);
  if (!record(value) || typeof value.ticket !== 'string' || !Array.isArray(value.changes))
    return unexpected('documents');
  return value as unknown as DocumentPass;
}
export async function documentsKeep(ticket: string, applied: boolean): Promise<void> {
  await integrationRequest('POST', '/v1/account/documents-keep', { ticket, applied });
}

/** Seals a file and leaves it for another device. Gives the number of parts. */
export async function cloudSendFile(id: string): Promise<number> {
  const value = await integrationRequest('POST', '/v1/account/file', { id });
  return record(value) && typeof value.parts === 'number' ? value.parts : unexpected('file');
}

/** The connected services, and what a person can approve in each. */
export async function connectedTools(): Promise<ActTarget[]> {
  const value = await integrationRequest('GET', '/v1/integrations');
  if (!record(value) || !Array.isArray(value.integrations)) return unexpected('integrations');
  const catalog: unknown[] = Array.isArray(value.catalog) ? value.catalog : [];
  return value.integrations.flatMap((entry: unknown) => {
    if (!record(entry) || entry.kind !== 'mcp') return [];
    if (typeof entry.name !== 'string' || typeof entry.id !== 'string') return [];
    const known = catalog.find((item) => record(item) && item.id === entry.provider);
    const acts: unknown[] = record(known) && Array.isArray(known.acts) ? known.acts : [];
    const verbs = (['mail-draft', 'mail-send', 'event'] as const).filter((verb) =>
      acts.includes(verb),
    );
    return [{ id: entry.id, name: entry.name, verbs }];
  });
}

export type AccountProvider = 'codex-sdk' | 'claude-sdk';
export interface AccountStatus {
  state: 'signed-out' | 'signing-in' | 'signed-in';
  /** For example the plan name. Never an email address or a token. */
  label: string;
  /** A sign-in that ended without success, in words for the person. */
  error: string;
  /** A program already on this computer can answer, or does. */
  program?: 'found' | 'used';
}
export type AccountStatuses = Record<AccountProvider, AccountStatus>;
export interface AccountLimits {
  reached: boolean;
  windows: { used: number; minutes: number; resetsAt: string }[];
}
export interface ModelOption {
  id: string;
  name: string;
  description: string;
  isDefault: boolean;
  efforts: Effort[];
}

function accountStatus(value: unknown): AccountStatus {
  if (
    !record(value) ||
    (value.state !== 'signed-out' && value.state !== 'signing-in' && value.state !== 'signed-in') ||
    typeof value.label !== 'string' ||
    typeof value.error !== 'string'
  )
    return unexpected('account status');
  return {
    state: value.state,
    label: value.label.slice(0, 80),
    error: value.error.slice(0, 300),
    ...(value.program === 'found' || value.program === 'used' ? { program: value.program } : {}),
  };
}
export async function accountStatuses(): Promise<AccountStatuses> {
  const value = await integrationRequest('GET', '/v1/accounts');
  if (!record(value)) return unexpected('account status');
  return {
    'codex-sdk': accountStatus(value['codex-sdk']),
    'claude-sdk': accountStatus(value['claude-sdk']),
  };
}
/** What is left of the ChatGPT plan, when it says. */
export async function accountLimits(): Promise<AccountLimits | undefined> {
  const value = await integrationRequest('GET', '/v1/accounts/limits');
  if (!record(value)) return unexpected('account limits');
  const { limits } = value;
  if (!record(limits) || !Array.isArray(limits.windows)) return undefined;
  const windows = limits.windows.flatMap((window: unknown) =>
    record(window) &&
    typeof window.used === 'number' &&
    typeof window.minutes === 'number' &&
    typeof window.resetsAt === 'string'
      ? [{ used: window.used, minutes: window.minutes, resetsAt: window.resetsAt }]
      : [],
  );
  return windows.length ? { reached: limits.reached === true, windows } : undefined;
}
/** Opens the provider's own page in the system browser. Poll accountStatuses for the result. */
export async function accountLogin(provider: AccountProvider): Promise<void> {
  await integrationRequest('POST', `/v1/accounts/${provider}/login`);
}
export async function accountCancel(provider: AccountProvider): Promise<void> {
  await integrationRequest('POST', `/v1/accounts/${provider}/cancel`);
}
/** Replies come from the program on this computer, with its own sign-in. */
export async function accountUse(provider: AccountProvider): Promise<void> {
  await integrationRequest('POST', `/v1/accounts/${provider}/use`);
}
export async function accountLogout(provider: AccountProvider): Promise<void> {
  await integrationRequest('POST', `/v1/accounts/${provider}/logout`);
}
export async function listModels(provider: string): Promise<ModelOption[]> {
  const value = await integrationRequest('POST', '/v1/models/list', { provider });
  if (!record(value) || !Array.isArray(value.models)) return unexpected('model list');
  return value.models.slice(0, 1000).map((model: unknown) => {
    if (!record(model) || typeof model.id !== 'string' || typeof model.name !== 'string')
      return unexpected('model list');
    return {
      id: model.id,
      name: model.name,
      description: typeof model.description === 'string' ? model.description : '',
      isDefault: model.isDefault === true,
      efforts: efforts.filter(
        (level) => Array.isArray(model.efforts) && model.efforts.includes(level),
      ),
    };
  });
}

export interface AssistantStatus {
  id: string;
  address: string;
  connected: boolean;
  /** Absent for one that is not connected. */
  reachable?: boolean;
  /** For one that runs as a program: whether it is on this computer. */
  found?: boolean;
}
export async function assistantStatuses(): Promise<AssistantStatus[]> {
  const value = await integrationRequest('GET', '/v1/assistants');
  if (!record(value) || !Array.isArray(value.assistants)) return unexpected('assistants');
  return value.assistants.map((entry: unknown) =>
    record(entry)
      ? {
          id: String(entry.id),
          address: String(entry.address ?? ''),
          connected: entry.connected === true,
          ...(typeof entry.reachable === 'boolean' ? { reachable: entry.reachable } : {}),
          ...(typeof entry.found === 'boolean' ? { found: entry.found } : {}),
        }
      : unexpected('assistants'),
  );
}
export async function connectAssistant(id: string, address: string, key: string): Promise<void> {
  await integrationRequest('POST', '/v1/assistants/' + id, { address, key });
}
export async function disconnectAssistant(id: string): Promise<void> {
  await integrationRequest('DELETE', '/v1/assistants/' + id);
}
export async function assistantReply(
  id: string,
  conversation: string,
  messages: string[],
  draft: string,
): Promise<{ text: string; stopped: boolean }> {
  const value = await integrationRequest('POST', `/v1/assistants/${id}/reply`, {
    conversation,
    messages,
    draft,
  });
  if (!record(value) || typeof value.text !== 'string') return unexpected('assistant reply');
  return { text: value.text, stopped: value.stopped === true };
}
export async function stopAssistantReply(draft: string): Promise<void> {
  await integrationRequest('POST', `/v1/drafts/${draft}/stop`);
}

/** One model call without connected tools, so private text cannot end up in a tool request. */
export async function plainReply(
  { provider, model, messages, effort }: ModelTurn,
  draft?: string,
): Promise<string> {
  const value = await integrationRequest('POST', '/v1/models/reply', {
    ...(draft ? { draft } : {}),
    provider,
    model,
    messages,
    ...(effort ? { effort } : {}),
  });
  // A stopped one brings nothing: nothing of it was shown yet.
  if (record(value) && value.stopped === true) return '';
  if (!record(value) || typeof value.text !== 'string' || !value.text.trim())
    return unexpected('model reply');
  return value.text;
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

export async function unreadBadge(count: number): Promise<void> {
  if (native) await call('unread_badge', { count });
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

/** The input level over the last moment and how long the recording is. */
export async function voiceLevel(): Promise<{ level: number; seconds: number }> {
  const value = await call('voice_level');
  if (!record(value)) return unexpected('voice_level');
  const { level, seconds } = value;
  if (typeof level !== 'number' || !(level >= 0 && level <= 1)) return unexpected('voice_level');
  if (typeof seconds !== 'number' || !(seconds >= 0)) return unexpected('voice_level');
  return { level, seconds };
}

export interface FocusState {
  /** Someone is writing or working right now. */
  busy: boolean;
  /** The playful line while nothing else can be shown. */
  phrase: string;
  /** Markdown, as far as it got. */
  text: string;
  /** What was added, or what waits in the conversation. */
  note: string;
  error: string;
  /** The way out of the error, if there is one. */
  fix: '' | 'permissions' | 'model';
  /** The step of a running task. */
  step: string;
  ask: { kind: ControlAsk['kind']; text: string } | null;
  /** Agents may use the apps on this computer. */
  computer: boolean;
  language: string;
  hasKey: boolean;
  /** A meeting is being recorded. */
  recording?: boolean;
  /** What happened out of sight since the person last looked. `own` is the reply shown here. */
  news: { id: string; title: string; body: string; own: boolean }[];
}

export interface ControlAsk {
  id: string;
  kind: 'approve' | 'hand-over';
  text: string;
  /** Buys, sends and deletes nothing. */
  minor?: true;
}
export interface ControlStatus {
  id: string;
  state: 'running' | 'waiting' | 'done' | 'failed' | 'stopped';
  steps: string[];
  work: WorkItem[];
  ask?: ControlAsk | undefined;
  text: string;
  clear?: boolean;
  held?: boolean;
}
const controlStates = ['running', 'waiting', 'done', 'failed', 'stopped'] as const;
function decodeControl(value: unknown): ControlStatus {
  if (!record(value) || typeof value.id !== 'string' || typeof value.text !== 'string')
    return unexpected('task status');
  const state = controlStates.find((entry) => entry === value.state);
  if (!state || !Array.isArray(value.steps)) return unexpected('task status');
  const { ask } = value;
  return {
    id: value.id,
    state,
    text: value.text,
    steps: value.steps.filter((step: unknown) => typeof step === 'string'),
    work: decodeItems(value.work),
    ...(value.clear === true ? { clear: true } : {}),
    ...(value.held === true ? { held: true } : {}),
    ...(record(ask) && typeof ask.id === 'string' && typeof ask.text === 'string'
      ? {
          ask: {
            id: ask.id,
            text: ask.text,
            kind: ask.kind === 'hand-over' ? ('hand-over' as const) : ('approve' as const),
            ...(ask.minor === true && ask.kind !== 'hand-over' ? { minor: true as const } : {}),
          },
        }
      : {}),
  };
}
export async function controlStart(
  target: 'browser' | 'computer' | 'cloud',
  { provider, model, messages, effort }: ModelTurn,
): Promise<{ id: string }> {
  const value = await integrationRequest('POST', '/v1/control', {
    target,
    provider,
    model,
    messages,
    ...(effort ? { effort } : {}),
  });
  if (!record(value) || typeof value.id !== 'string') return unexpected('task');
  return { id: value.id };
}
export const controlStatus = async (id: string): Promise<ControlStatus> =>
  decodeControl(await integrationRequest('GET', '/v1/control/' + id));
export const controlAnswer = async (id: string, ask: string, allowed: boolean): Promise<void> =>
  void (await integrationRequest('POST', `/v1/control/${id}/answer`, { ask, allowed }));
export const controlStop = async (id: string): Promise<void> =>
  void (await integrationRequest('POST', `/v1/control/${id}/stop`));

export interface CloudComputerView {
  state: 'off' | 'starting' | 'on';
  /** This person has taken over. */
  held: boolean;
  /** Another device has taken over. */
  elsewhere?: boolean;
  /** How many phones see the screen. */
  phones?: number;
  /** Of this month, or -1 before the service said. */
  secondsLeft: number;
  error: string;
  /** Only from a view request: the newest picture. */
  seq: number;
  width: number;
  height: number;
  data: string;
}
export type CloudComputerStep =
  | 'status'
  | 'start'
  | 'stop'
  | 'erase'
  | 'view'
  | 'take'
  | 'give'
  | 'input'
  | 'disconnect';
/** The person's computer in the cloud, reached through the local runtime. */
export async function cloudComputer(
  step: CloudComputerStep,
  body: Record<string, unknown> = {},
): Promise<CloudComputerView> {
  const value = await integrationRequest('POST', '/v1/cloud/' + step, body);
  if (!record(value)) return unexpected('cloud computer');
  const number = (given: unknown, otherwise: number) =>
    typeof given === 'number' ? given : otherwise;
  return {
    state: value.state === 'on' || value.state === 'starting' ? value.state : 'off',
    held: value.held === true,
    ...(value.elsewhere === true ? { elsewhere: true } : {}),
    ...(typeof value.phones === 'number' && value.phones > 0 ? { phones: value.phones } : {}),
    secondsLeft: number(value.secondsLeft, -1),
    error: typeof value.error === 'string' ? value.error : '',
    seq: number(value.seq, 0),
    width: number(value.width, 0),
    height: number(value.height, 0),
    data: typeof value.data === 'string' ? value.data : '',
  };
}

/** The small window above other apps. Null hides it. */
export const controlBanner = (state: Record<string, unknown> | null): Promise<void> =>
  callVoid('control_banner', { state });
export async function onControlAnswer(handler: (answer: string) => void): Promise<void> {
  await globalThis.__TAURI__?.event?.listen?.('control-answer', (event) => {
    if (typeof event.payload === 'string') handler(event.payload);
  });
}

export interface WebTab {
  id: number;
  url: string;
  title: string;
  loading: boolean;
  back: boolean;
  forward: boolean;
}
export interface WebViewState {
  tabs: WebTab[];
  shown: number;
  /** The tab an agent works in. */
  agent?: number;
}
export interface WebArea {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** The browser inside the app. Its pages are drawn by the system, over the window. */
export async function webViewState(): Promise<WebViewState> {
  const value = await call('web_view_state');
  if (!record(value) || !Array.isArray(value.tabs)) return { tabs: [], shown: 0 };
  return {
    tabs: value.tabs.filter(record).map((tab) => ({
      id: Number(tab.id),
      url: String(tab.url ?? ''),
      title: String(tab.title ?? ''),
      loading: tab.loading === true,
      back: tab.back === true,
      forward: tab.forward === true,
    })),
    shown: Number(value.shown),
    ...(typeof value.agent === 'number' ? { agent: value.agent } : {}),
  };
}
export interface FolderChange {
  path: string;
  kind: 'added' | 'modified' | 'deleted';
  added: number;
  removed: number;
  binary: boolean;
  state: 'pending' | 'conflict' | 'accepted';
  canUndo: boolean;
}
export interface FolderDiff {
  path: string;
  binary: boolean;
  truncated: boolean;
  lines: { kind: 'same' | 'added' | 'removed' | 'gap'; text: string }[];
}
export interface FolderView {
  sandboxed: boolean;
  folder?: { name: string; path: string; auto: boolean; providers: string[] };
  changes: FolderChange[];
  run?: string;
}
export interface FolderProcess {
  id: string;
  room: string;
  name: string;
  command: string;
  startedAt: string;
  url?: string;
  output: string;
}
export interface FolderReplyResult {
  text: string;
  steps: MessageStep[];
  thought: string;
  thoughtSeconds: number;
}
export interface FolderRun {
  state: 'running' | 'waiting' | 'done' | 'stopped' | 'failed';
  text: string;
  thought: string;
  steps: string[];
  ask?: { id: string; text: string; command: string; remember?: boolean; phone?: string };
  list?: ChecklistItem[];
  error?: string;
  reply?: FolderReplyResult;
}
export type ProjectStep =
  | 'state'
  | 'remove'
  | 'folder'
  | 'allow'
  | 'auto'
  | 'reply'
  | 'run'
  | 'stop'
  | 'processes'
  | 'kill'
  | 'answer'
  | 'diff'
  | 'accept'
  | 'discard'
  | 'undo';
/** One step on the folder of a chat. Only the local runtime answers, and it checks what it gets. */
export async function projectStep<T>(step: ProjectStep, body: object): Promise<T> {
  const value = await integrationRequest('POST', '/v1/project/' + step, body);
  if (!record(value)) return unexpected('folder ' + step);
  return value as T;
}
/** Opens the folder dialog where there is one. Null when the person closed it. */
export async function projectAddFolder(room: string): Promise<FolderView | null> {
  const value = await call('project_add_folder', { room });
  if (value === null) return null;
  if (!record(value) || !Array.isArray(value.changes)) return unexpected('project_add_folder');
  return value as unknown as FolderView;
}
export type CodeStep =
  | 'setup'
  | 'install'
  | 'login'
  | 'cancel'
  | 'token'
  | 'token-remove'
  | 'repos'
  | 'create'
  | 'clone'
  | 'folder'
  | 'places'
  | 'forget'
  | 'board'
  | 'item'
  | 'pull'
  | 'comment'
  | 'close'
  | 'pull-review'
  | 'merge'
  | 'pull-read'
  | 'reply-draft'
  | 'session'
  | 'work'
  | 'work-diff'
  | 'publish'
  | 'review'
  | 'session-end';
/** One step of Code. Only the local runtime answers, and it checks what it gets. */
export async function codeStep<T>(step: CodeStep, body: object): Promise<T> {
  const value = await integrationRequest('POST', '/v1/code/' + step, body);
  if (!record(value)) return unexpected('code ' + step);
  return value as T;
}
/** Like `projectAddFolder`, for a project. */
export async function codeAddFolder(project: string): Promise<ProjectPlace | null> {
  const value = await call('code_add_folder', { project });
  if (value === null) return null;
  if (!record(value) || typeof value.path !== 'string') return unexpected('code_add_folder');
  return value as unknown as ProjectPlace;
}
export const webViewPlace = (area: WebArea | null): Promise<void> =>
  callVoid('web_view_place', { area });
export const webViewDo = (action: string, tab: number, url: string): Promise<void> =>
  callVoid('web_view_do', { action, tab, url });
/** JPEG, base64. */
export async function webViewPicture(width: number): Promise<string> {
  const value = await call('web_view_picture', { width });
  return typeof value === 'string' ? value : '';
}
export const webViewForget = (): Promise<void> => callVoid('web_view_forget');

export interface MeetingStatus {
  id: string;
  phase: 'recording' | 'paused' | 'finishing' | 'done';
  seconds: number;
  /** The number of the newest line. */
  last: number;
  /** Seconds of speech that still wait to be written down. */
  behind: number;
  /** Seconds since anybody was heard. */
  quiet: number;
  you: MeetingHeard;
  others: MeetingHeard;
  trouble: boolean;
}
export type MeetingHeard = 'ok' | 'silent' | 'missing';
function meetingStatus(value: unknown): MeetingStatus {
  if (!record(value) || typeof value.id !== 'string') return unexpected('meeting status');
  const phase = (['recording', 'paused', 'finishing', 'done'] as const).find(
    (entry) => entry === value.phase,
  );
  const number = (name: string) => {
    const found = value[name];
    return integer(found, 0) ? found : unexpected('meeting status');
  };
  const heard = (name: string): MeetingHeard =>
    value[name] === 'ok' || value[name] === 'silent' ? value[name] : 'missing';
  if (!phase) return unexpected('meeting status');
  return {
    id: value.id,
    phase,
    seconds: number('seconds'),
    last: number('last'),
    behind: number('behind'),
    quiet: number('quiet'),
    you: heard('you'),
    others: heard('others'),
    trouble: value.trouble === true,
  };
}
export const meetingStart = async (id: string, language: string): Promise<MeetingStatus> =>
  meetingStatus(await call('meeting_start', { id, language }));
export const meetingPause = async (id: string): Promise<MeetingStatus> =>
  meetingStatus(await call('meeting_pause', { id }));
export const meetingResume = async (id: string): Promise<MeetingStatus> =>
  meetingStatus(await call('meeting_resume', { id }));
export const meetingStop = async (id: string): Promise<MeetingStatus> =>
  meetingStatus(await call('meeting_stop', { id }));
/** Without an id, the meeting that is being recorded or written down, if any. */
export async function meetingState(id?: string): Promise<MeetingStatus | null> {
  const value = await call('meeting_state', { id: id ?? null });
  return value === null || value === undefined ? null : meetingStatus(value);
}
export async function meetingLines(id: string, after: number): Promise<MeetingLine[]> {
  return decodeLines(await call('meeting_lines', { id, after }));
}
export const meetingForget = (id: string): Promise<void> => callVoid('meeting_forget', { id });

/** A file pasted into the bar of Focus mode, base64. */
export interface FocusFile {
  name: string;
  data: string;
}
/** What the floating helper shows. */
export const focusState = (state: FocusState): Promise<void> => callVoid('focus_state', { state });
export const focusVeil = (on: boolean): Promise<void> => callVoid('focus_veil', { on });
export async function onFocus(handlers: {
  mode(on: boolean): void;
  say(text: string, files: FocusFile[]): void;
  act(action: string, id: string): void;
}): Promise<void> {
  const listen = globalThis.__TAURI__?.event?.listen;
  await listen?.('focus-mode', ({ payload }) => handlers.mode(payload === true));
  await listen?.('focus-say', ({ payload }) => {
    if (!record(payload) || typeof payload.text !== 'string') return;
    const files = Array.isArray(payload.files) ? payload.files.filter(record) : [];
    handlers.say(
      payload.text,
      files.map(({ name, data }) => ({ name: String(name), data: String(data) })),
    );
  });
  await listen?.('focus-act', ({ payload }) => {
    if (record(payload) && typeof payload.action === 'string')
      handlers.act(payload.action, typeof payload.id === 'string' ? payload.id : '');
  });
}

export interface SystemPermissions {
  platform: string;
  permissions: { id: string; state: 'granted' | 'denied' | 'ask' }[];
}
export async function permissionStatus(): Promise<SystemPermissions> {
  const value = await call('permission_status');
  if (!record(value) || typeof value.platform !== 'string' || !Array.isArray(value.permissions))
    return unexpected('permission_status');
  return {
    platform: value.platform,
    permissions: value.permissions.map((entry: unknown) => {
      if (!record(entry) || typeof entry.id !== 'string') return unexpected('permission_status');
      const { id, state } = entry;
      return { id, state: state === 'granted' || state === 'denied' ? state : 'ask' };
    }),
  };
}
export const permissionRequest = (kind: string): Promise<void> =>
  callVoid('permission_request', { kind });
export const permissionOpen = (kind: string): Promise<void> =>
  callVoid('permission_open', { kind });
/** Some permissions count only after the app starts again. */
export const appReopen = (): Promise<void> => callVoid('app_reopen');

export interface FoundUpdate {
  current: string;
  /** Empty when this is the newest one. */
  version: string;
  notes: string;
  /** False when this build can only point to the download page. */
  installs: boolean;
}
export async function appVersion(): Promise<string> {
  const value = await call('app_version');
  return typeof value === 'string' ? value : unexpected('app_version');
}
export async function updateCheck(): Promise<FoundUpdate> {
  const value = await call('update_check');
  if (
    !record(value) ||
    typeof value.current !== 'string' ||
    typeof value.version !== 'string' ||
    typeof value.notes !== 'string' ||
    typeof value.installs !== 'boolean'
  )
    return unexpected('update_check');
  const { current, version, notes, installs } = value;
  return { current, version, notes, installs };
}
export const updateDownload = (): Promise<void> => callVoid('update_download');
/** Swaps the app and starts the new one. */
export const updateInstall = (): Promise<void> => callVoid('update_install');

/** Opens a web page in the person's own browser. */
export async function openLink(url: string): Promise<void> {
  if (native) return callVoid('open_link', { url });
  window.open(url, '_blank', 'noopener');
}

export type VoiceEngine = 'device' | 'openai';
/** Whether this computer can turn speech in the given language into text without the network. */
export async function voiceOnDevice(language: string): Promise<boolean> {
  if (!native) return false;
  const value = await call('voice_on_device', { language });
  return typeof value === 'boolean' ? value : unexpected('voice_on_device');
}

/** Loads the bundled voice. False when it does not speak the language. */
export async function voiceSpeaks(language: string): Promise<boolean> {
  if (!native) return false;
  const value = await integrationRequest('POST', '/v1/voice/wake', { task: 'say', language });
  return record(value) && value.ready === true;
}

/** A WAV file with the text spoken on this computer. */
export async function voiceSay(
  text: string,
  language: string,
  voice: number,
): Promise<ArrayBuffer> {
  const value = await integrationRequest('POST', '/v1/voice/say', { text, language, voice });
  if (!record(value) || typeof value.audio !== 'string') return unexpected('voice');
  return Uint8Array.from(atob(value.audio), (char) => char.charCodeAt(0)).buffer;
}

/** Opens the microphone for a call with the cloud voice. */
export async function voiceStreamStart(): Promise<void> {
  await call('voice_stream_start');
}

/** What the microphone heard since the last take. */
export async function voiceStreamTake(): Promise<{ audio: string; level: number }> {
  const value = await call('voice_stream_take');
  if (!record(value) || typeof value.audio !== 'string' || typeof value.level !== 'number')
    return unexpected('voice_stream_take');
  return { audio: value.audio, level: value.level };
}

/** A step of the call with the cloud voice that the local service holds. */
export const voiceLive = (body: object): Promise<unknown> =>
  integrationRequest('POST', '/v1/voice/live', body);

export async function voiceTranscribe(
  engine: VoiceEngine = 'openai',
  language = '',
): Promise<string> {
  const value = await call('voice_transcribe', { engine, language });
  if (typeof value !== 'string' || !value.trim()) return unexpected('voice_transcribe');
  return value;
}

import type {
  AccountLimits,
  AccountProvider,
  AccountStatus,
  AccountStatuses,
  ModelOption,
} from '../bridge/platform.js';

export interface AccountBridge {
  statuses(): Promise<AccountStatuses>;
  limits(): Promise<AccountLimits | undefined>;
  login(provider: AccountProvider): Promise<void>;
  cancel(provider: AccountProvider): Promise<void>;
  logout(provider: AccountProvider): Promise<void>;
  models(provider: string): Promise<ModelOption[]>;
}
export type ModelList =
  | { state: 'loading' }
  | { state: 'ready'; models: ModelOption[] }
  | { state: 'failed'; error: string };

/** What the person is choosing. An empty model means "whatever the list marks as default". */
export interface ModelDraft {
  provider: string;
  model: string;
  local: boolean;
  custom: boolean;
}
/** What is on screen after a draw. */
export interface ModelScreen {
  chooser: boolean;
  /** The provider whose model list is showing, or empty. */
  provider: string;
  visible: boolean;
}

export const isAccountProvider = (value: string): value is AccountProvider =>
  value === 'codex-sdk' || value === 'claude-sdk';

export function chooseProvider(
  draft: ModelDraft,
  provider: string,
  saved: { provider: string; model: string },
): void {
  draft.provider = provider;
  draft.model = provider === saved.provider ? saved.model : '';
  draft.local = provider === 'ollama';
  draft.custom = false;
}

export const customModel = '__custom';
export function pickModel(
  models: readonly ModelOption[],
  model: string,
  custom: boolean,
): { selected: string; value: string } {
  if (custom || !models.length || (model && !models.some((entry) => entry.id === model)))
    return { selected: customModel, value: model };
  const id = model || (models.find((entry) => entry.isDefault) ?? models[0]).id;
  return { selected: id, value: id };
}

export type AccountPhase = 'signed-out' | 'waiting' | 'signed-in' | 'failed';
export function accountPhase(status: AccountStatus | undefined): AccountPhase {
  if (status?.state === 'signed-in') return 'signed-in';
  if (status?.state === 'signing-in') return 'waiting';
  return status?.error ? 'failed' : 'signed-out';
}

const signedOut = (error = ''): AccountStatus => ({ state: 'signed-out', label: '', error });
const reason = (error: unknown) =>
  String(error instanceof Error ? error.message : error).slice(0, 200);

/** Sign-in status and model lists for whichever screen shows them. Nothing here is saved. */
export class Accounts {
  statuses: AccountStatuses | undefined;
  limits: AccountLimits | undefined;
  private limitsFor: AccountStatuses['codex-sdk']['state'] | undefined;
  readonly models = new Map<string, ModelList>();
  private screen: ModelScreen = { chooser: false, provider: '', visible: false };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private loading = false;
  private readonly bridge: AccountBridge | undefined;
  private readonly changed: () => void;
  private readonly interval: number;

  constructor(bridge: AccountBridge | undefined, changed: () => void, interval = 1500) {
    this.bridge = bridge;
    this.changed = changed;
    this.interval = interval;
  }

  /** Call after every draw. Leaving the screen stops polling and drops what was fetched. */
  show(screen: ModelScreen): void {
    this.screen = screen;
    if (!screen.chooser) {
      this.stop();
      this.models.clear();
      this.statuses = undefined;
      this.limits = undefined;
      this.limitsFor = undefined;
      return;
    }
    if (!this.statuses && !this.loading) void this.refresh();
    if (screen.provider && !this.models.has(screen.provider)) void this.load(screen.provider);
    this.schedule();
  }

  private stop() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
  private schedule() {
    const waiting =
      this.statuses && Object.values(this.statuses).some((s) => s.state === 'signing-in');
    if (!waiting || !this.screen.chooser || !this.screen.visible) return this.stop();
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      void this.refresh();
    }, this.interval);
  }

  async refresh(): Promise<void> {
    if (!this.bridge) return;
    this.loading = true;
    let next: AccountStatuses;
    try {
      next = await this.bridge.statuses();
    } catch (error) {
      // A failed poll keeps what was known, so a running sign-in is not reported as lost.
      next = this.statuses ?? {
        'codex-sdk': signedOut(reason(error)),
        'claude-sdk': signedOut(reason(error)),
      };
    } finally {
      this.loading = false;
    }
    if (!this.screen.chooser) return;
    for (const provider of ['codex-sdk', 'claude-sdk'] as const)
      if (next[provider].state !== this.statuses?.[provider].state && this.statuses)
        this.models.delete(provider);
    this.statuses = next;
    this.changed();
    this.schedule();
    const { state } = next['codex-sdk'];
    if (state === this.limitsFor) return;
    this.limitsFor = state;
    this.limits = undefined;
    if (state !== 'signed-in') return;
    const limits = await this.bridge.limits().catch(() => undefined);
    if (this.limitsFor !== state) return;
    this.limits = limits;
    this.changed();
  }

  private set(provider: AccountProvider, status: AccountStatus) {
    this.statuses = {
      'codex-sdk': signedOut(),
      'claude-sdk': signedOut(),
      ...this.statuses,
      [provider]: status,
    };
    this.changed();
  }

  async login(provider: AccountProvider): Promise<void> {
    if (!this.bridge) return;
    this.set(provider, { state: 'signing-in', label: '', error: '' });
    try {
      await this.bridge.login(provider);
    } catch (error) {
      this.set(provider, signedOut(reason(error)));
      return;
    }
    this.schedule();
  }
  async cancel(provider: AccountProvider): Promise<void> {
    this.stop();
    await this.bridge?.cancel(provider);
    this.set(provider, signedOut());
    await this.refresh();
  }
  async logout(provider: AccountProvider): Promise<void> {
    await this.bridge?.logout(provider);
    this.models.delete(provider);
    await this.refresh();
  }

  async load(provider: string): Promise<void> {
    if (!this.bridge) return;
    const pending: ModelList = { state: 'loading' };
    this.models.set(provider, pending);
    this.changed();
    let result: ModelList;
    try {
      result = { state: 'ready', models: await this.bridge.models(provider) };
    } catch (error) {
      result = { state: 'failed', error: reason(error) };
    }
    if (this.models.get(provider) !== pending) return;
    this.models.set(provider, result);
    this.changed();
  }
  forget(provider: string) {
    this.models.delete(provider);
  }
}

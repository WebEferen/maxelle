import type { Workspace } from '@maxelle/core';
import type { Billing, PaidPlan, Plan } from '../../../packages/sync/plan.js';
import type { BillingStep, CloudAccount, CloudStep } from '../bridge/platform.js';

export interface CloudHost {
  status(): Promise<CloudAccount>;
  step(step: CloudStep): Promise<CloudAccount>;
  /** Missing on the phone, which sells nothing. */
  pay?(step: BillingStep, plan?: PaidPlan): Promise<CloudAccount>;
  enter(code: string): Promise<CloudAccount>;
  /** Asks the service for the plan now. Missing where the host only reads what it last held. */
  refresh?(): Promise<CloudAccount>;
  /** Emails a code to set a password with, for a new account or a forgotten password. */
  email(address: string): Promise<CloudAccount>;
  otp(code: string, password: string): Promise<CloudAccount>;
  password(address: string, password: string): Promise<CloudAccount>;
  sync(workspace: Workspace): Promise<{
    ticket: string;
    workspace?: Workspace;
    plan?: Plan;
    billing?: Billing;
    work?: { on: boolean };
  }>;
  keep(ticket: string): Promise<void>;
  current(): Workspace;
  /** Saves the merged workspace, unless the person changed something since `before`. */
  replace(before: Workspace, next: Workspace): Promise<boolean>;
  changed(): void;
  visible(): boolean;
  /** Someone is talking to this computer from another device. */
  lively(): boolean;
  synced(): void;
  /** Answers when another device says there is something new, or after a while that none did. */
  look?(): Promise<boolean>;
}
export interface CloudView extends CloudAccount {
  syncing: boolean;
  /** When both sides last agreed, or empty. */
  last: string;
}

const settle = 4000;
const every = 60_000;
const talking = 6000;
/** The service sleeps between requests, so a window nobody looks at rarely wakes it. */
const hidden = 30 * 60_000;
const attempts = 4;
/** However often another device speaks, a round starts at most this often. */
const apart = 3000;

interface ManualSync {
  session: number;
  /** Waiting for an earlier round or looking the plan up; nothing else may start a sync. */
  preparing: boolean;
  promise: Promise<void>;
}

const messageOf = (error: unknown): string =>
  String(error instanceof Error ? error.message : error)
    .replace(/^Error: /, '')
    .replace(/ \(\d{3}\)$/, '');

/** Keeps this device and the encrypted copy in step while the person is signed in. */
export class CloudSync {
  view: CloudView = {
    state: 'off',
    label: '',
    error: '',
    keys: true,
    plan: 'basic',
    syncing: false,
    last: '',
  };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private resend: ReturnType<typeof setTimeout> | undefined;
  private nudged = false;
  private deferred = false;
  private began = 0;
  private listening = false;
  /** Changes when an account action starts and when it ends. */
  private generation = 0;
  /** Changes when an action that begins or ends a session starts and ends. */
  private session = 0;
  private actions = 0;
  private sessionActions = 0;
  private planRevision = 0;
  private refreshing: { generation: number; promise: Promise<void> } | undefined;
  private manual: ManualSync | undefined;
  private readonly host: CloudHost;
  private readonly delays: { settle: number; every: number; poll: number };

  constructor(host: CloudHost, delays = { settle, every, poll: 1500 }) {
    this.host = host;
    this.delays = delays;
  }

  async start(): Promise<void> {
    const generation = this.generation;
    try {
      const account = await this.host.status();
      if (generation === this.generation && !this.actions) this.set(account);
    } catch {
      return;
    }
    this.plan(0);
  }

  /** After a change here. Several quick ones go together. */
  soon(): void {
    if (this.view.state === 'on' && !this.running) this.deferOrPlan(this.delays.settle);
  }

  /** The person came back to the window. */
  returned(): void {
    if (this.view.state === 'on' && !this.running) this.deferOrPlan(0);
  }

  /** Another device has something new. */
  nudge(): void {
    if (this.view.state !== 'on') return;
    this.nudged = true;
    if (!this.running) this.plan(this.wait());
  }

  private deferOrPlan(delay: number): void {
    if (this.preparing()) this.deferred = true;
    else this.plan(delay);
  }

  private preparing(): boolean {
    return !!this.manual?.preparing && this.manual.session === this.session;
  }

  private wait(): number {
    return Math.max(0, this.began + apart - Date.now());
  }

  /** Asks the host again and again while syncing is on. The host holds each question a while. */
  private async listen(): Promise<void> {
    if (this.listening || !this.host.look || this.view.worker) return;
    this.listening = true;
    while (this.view.state === 'on') {
      let rest = 30_000;
      try {
        if (await this.host.look()) {
          this.nudge();
          rest = 0;
        } else rest = 1000;
      } catch {
        // The host may answer again later.
      }
      if (rest) await new Promise((resolve) => setTimeout(resolve, rest));
    }
    this.listening = false;
  }

  private set(patch: Partial<CloudView>): void {
    const next = { ...this.view, ...patch };
    const quiet = (Object.keys(next) as (keyof CloudView)[]).every(
      (key) => JSON.stringify(next[key]) === JSON.stringify(this.view[key]),
    );
    const sent = next.mail?.resendAt;
    if (sent !== this.view.mail?.resendAt) {
      clearTimeout(this.resend);
      // The button to ask for another code wakes up by itself.
      if (sent) this.resend = setTimeout(() => this.host.changed(), sent - Date.now() + 100);
    }
    this.view = next;
    if (next.state === 'on') void this.listen();
    if (!quiet) this.host.changed();
  }

  private plan(delay: number): void {
    clearTimeout(this.timer);
    if (this.preparing()) return;
    const { state } = this.view;
    if (state === 'signing-in') this.timer = setTimeout(() => void this.watch(), this.delays.poll);
    else if (state === 'on') this.timer = setTimeout(() => void this.run(false), delay);
  }

  /** The sign-in finishes in the browser, so its result is looked up. */
  private async watch(): Promise<void> {
    const generation = this.generation;
    try {
      const account = await this.host.status();
      if (generation === this.generation && !this.actions) this.set(account);
    } catch {
      // The next look may work.
    }
    if (generation === this.generation) this.plan(0);
    // Polling for the browser goes on unless another action decides what happens next.
    else if (!this.actions && this.view.state === 'signing-in') this.plan(0);
  }

  private beginAction(changesSession: boolean): () => void {
    const change = (delta: number) => {
      this.generation++;
      this.planRevision++;
      this.actions += delta;
      if (changesSession) {
        this.session++;
        this.sessionActions += delta;
      }
    };
    change(1);
    return () => change(-1);
  }

  async act(step: CloudStep): Promise<void> {
    clearTimeout(this.timer);
    const end = this.beginAction(
      step === 'google' ||
        step === 'github' ||
        step === 'cancel' ||
        step === 'leave' ||
        step === 'erase' ||
        step === 'delete',
    );
    try {
      await this.running;
      this.take(await this.host.step(step));
    } finally {
      end();
    }
    this.plan(0);
  }

  /** A part that is gone from the account goes from the view too. */
  private take(account: CloudAccount): void {
    this.set({
      ...account,
      billing: account.billing,
      work: account.work,
      mail: account.mail,
      ...(account.state === 'off' ? { last: '' } : {}),
    });
  }

  /** The steps of the sign-in with an email say what went wrong under their field. */
  email(address: string): Promise<void> {
    return this.signingIn(() => this.host.email(address));
  }

  otp(code: string, password: string): Promise<void> {
    return this.signingIn(() => this.host.otp(code, password));
  }

  password(address: string, password: string): Promise<void> {
    return this.signingIn(() => this.host.password(address, password));
  }

  private async signingIn(step: () => Promise<CloudAccount>): Promise<void> {
    const end = this.beginAction(true);
    try {
      this.set({ error: '' });
      this.take(await step());
    } catch (error) {
      this.set({ error: messageOf(error) });
    } finally {
      end();
    }
    this.plan(0);
  }

  /** Nothing syncs here: the plan is looked up when the person comes back from the browser. */
  async pay(step: BillingStep, plan?: PaidPlan): Promise<void> {
    if (!this.host.pay) return;
    const end = this.beginAction(false);
    try {
      this.set(await this.host.pay(step, plan));
    } finally {
      end();
    }
  }

  async enter(code: string): Promise<void> {
    const end = this.beginAction(false);
    try {
      this.set(await this.host.enter(code));
    } finally {
      end();
    }
    this.plan(0);
  }

  /** Looks the plan up now, for a screen that shows it or a sync the person asked for. */
  refresh(): Promise<void> {
    const refresh = this.host.refresh?.bind(this.host);
    if (!refresh) return Promise.resolve();
    if (this.view.state !== 'on' && this.view.state !== 'code') return Promise.resolve();
    if (this.actions) return Promise.resolve();
    const generation = this.generation;
    if (this.refreshing?.generation === generation) return this.refreshing.promise;
    const entry = { generation, promise: Promise.resolve() };
    entry.promise = (async () => {
      try {
        const account = await refresh();
        if (generation !== this.generation || this.actions) return;
        this.planRevision++;
        // Looking the plan up does not repair an earlier sync.
        const error =
          account.state !== 'off' && account.label === this.view.label && !account.error
            ? this.view.error
            : account.error;
        this.take({ ...account, error });
      } catch {
        // The last known plan stays until the next look.
      } finally {
        if (this.refreshing === entry) this.refreshing = undefined;
      }
    })();
    this.refreshing = entry;
    return entry.promise;
  }

  /** `asked` is a click. Then the progress shows, and the plan is looked up first. */
  run(asked: boolean): Promise<void> {
    if (this.view.state !== 'on') return Promise.resolve();
    const current = this.manual?.session === this.session ? this.manual : undefined;
    if (current) {
      if (asked) return current.promise;
      if (!current.preparing && this.running) {
        clearTimeout(this.timer);
        return this.running;
      }
      // The person asked first. What arrives meanwhile is synced after that round.
      this.deferred = true;
      return current.promise;
    }
    clearTimeout(this.timer);
    if (!asked) return this.round();
    if (this.sessionActions) return Promise.resolve();

    const manual: ManualSync = {
      session: this.session,
      preparing: true,
      promise: Promise.resolve(),
    };
    this.manual = manual;
    this.deferred = false;
    const valid = () =>
      manual.session === this.session && !this.sessionActions && this.view.state === 'on';
    this.set({ syncing: true });
    manual.promise = (async () => {
      try {
        // A round already under way may have read the plan before this click.
        await Promise.resolve(this.running);
        if (valid()) await this.refresh();
        if (!valid() || this.manual !== manual) return;
        manual.preparing = false;
        this.set({ syncing: true });
        await this.round(manual);
      } finally {
        if (this.manual === manual) {
          this.manual = undefined;
          if (!this.running) {
            this.set({ syncing: false });
            if (!this.actions) this.plan(this.deferred ? this.wait() : 0);
          }
          this.deferred = false;
        }
      }
    })();
    return manual.promise;
  }

  private round(manual?: ManualSync): Promise<void> {
    if (!this.running) {
      this.began = Date.now();
      this.nudged = false;
    }
    this.running ??= this.exchange().then((done) => {
      this.running = undefined;
      if (manual && this.manual === manual) this.manual = undefined;
      if (this.preparing()) {
        // Keep showing progress while the person waits for the refresh.
        this.set({ syncing: true });
      } else {
        this.set({ syncing: false });
        const again = this.nudged || this.deferred;
        this.deferred = false;
        this.plan(
          again
            ? this.wait()
            : this.host.lively()
              ? talking
              : this.host.visible()
                ? this.delays.every
                : hidden,
        );
      }
      if (done) this.host.synced();
    });
    return this.running;
  }

  private async exchange(): Promise<boolean> {
    let done = false;
    const session = this.session;
    try {
      for (let attempt = 0; attempt < attempts; attempt++) {
        const before = this.host.current();
        const revision = this.planRevision;
        const { ticket, workspace, plan, billing, work } = await this.host.sync(before);
        if (plan && session === this.session && revision === this.planRevision)
          this.set({ plan, work, ...(billing ? { billing } : {}) });
        if (workspace && !(await this.host.replace(before, workspace))) continue;
        await this.host.keep(ticket);
        // Something was typed meanwhile, so it goes with the next round.
        if (!workspace && this.host.current() !== before) continue;
        break;
      }
      if (session === this.session) this.set({ error: '', last: new Date().toISOString() });
      done = true;
    } catch (error) {
      const message = messageOf(error);
      const generation = this.generation;
      const revision = this.planRevision;
      const account = await this.host.status().catch(() => undefined);
      if (session === this.session && !this.sessionActions) {
        if (generation === this.generation && !this.actions && revision === this.planRevision)
          this.set({ ...account, error: account?.error || message });
        else if (!this.actions) this.set({ error: message });
      }
    }
    return done;
  }
}

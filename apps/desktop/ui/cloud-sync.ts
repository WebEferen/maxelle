import type { Workspace } from '@maxelle/core';
import type { Billing, PaidPlan, Plan } from '../../../packages/sync/plan.js';
import type { BillingStep, CloudAccount, CloudStep } from '../bridge/platform.js';

export interface CloudHost {
  status(): Promise<CloudAccount>;
  step(step: CloudStep): Promise<CloudAccount>;
  /** Missing on the phone, which sells nothing. */
  pay?(step: BillingStep, plan?: PaidPlan): Promise<CloudAccount>;
  enter(code: string): Promise<CloudAccount>;
  /** Emails a code to sign in with. */
  email(address: string): Promise<CloudAccount>;
  otp(code: string): Promise<CloudAccount>;
  sync(
    workspace: Workspace,
  ): Promise<{ ticket: string; workspace?: Workspace; plan?: Plan; billing?: Billing }>;
  keep(ticket: string): Promise<void>;
  current(): Workspace;
  /** Saves the merged workspace, unless the person changed something since `before`. */
  replace(before: Workspace, next: Workspace): Promise<boolean>;
  changed(): void;
  visible(): boolean;
  /** Someone is talking to this computer from another device. */
  lively(): boolean;
  synced(): void;
}
export interface Minutes {
  used: number;
  included: number;
}
export interface CloudView extends CloudAccount {
  /** Of calls and meetings this month. Absent until the service counts them. */
  minutes?: Minutes;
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
  private readonly host: CloudHost;
  private readonly delays: { settle: number; every: number; poll: number };

  constructor(host: CloudHost, delays = { settle, every, poll: 1500 }) {
    this.host = host;
    this.delays = delays;
  }

  async start(): Promise<void> {
    try {
      this.set(await this.host.status());
    } catch {
      return;
    }
    this.plan(0);
  }

  /** After a change here. Several quick ones go together. */
  soon(): void {
    if (this.view.state === 'on' && !this.running) this.plan(this.delays.settle);
  }

  /** The person came back to the window. */
  returned(): void {
    if (this.view.state === 'on' && !this.running) this.plan(0);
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
    if (!quiet) this.host.changed();
  }

  private plan(delay: number): void {
    clearTimeout(this.timer);
    const { state } = this.view;
    if (state === 'signing-in') this.timer = setTimeout(() => void this.watch(), this.delays.poll);
    else if (state === 'on') this.timer = setTimeout(() => void this.run(false), delay);
  }

  /** The sign-in finishes in the browser, so its result is looked up. */
  private async watch(): Promise<void> {
    try {
      this.set(await this.host.status());
    } catch {
      // The next look may work.
    }
    this.plan(0);
  }

  async act(step: CloudStep): Promise<void> {
    clearTimeout(this.timer);
    await this.running;
    this.take(await this.host.step(step));
    this.plan(0);
  }

  /** A part that is gone from the account goes from the view too. */
  private take(account: CloudAccount): void {
    this.set({
      ...account,
      billing: account.billing,
      mail: account.mail,
      ...(account.state === 'off' ? { last: '' } : {}),
    });
  }

  /** The steps of the sign-in with a code say what went wrong under their field. */
  email(address: string): Promise<void> {
    return this.signingIn(() => this.host.email(address));
  }

  otp(code: string): Promise<void> {
    return this.signingIn(() => this.host.otp(code));
  }

  private async signingIn(step: () => Promise<CloudAccount>): Promise<void> {
    this.set({ error: '' });
    try {
      this.take(await step());
    } catch (error) {
      this.set({ error: messageOf(error) });
    }
    this.plan(0);
  }

  /** Nothing syncs here: the plan is looked up when the person comes back from the browser. */
  async pay(step: BillingStep, plan?: PaidPlan): Promise<void> {
    if (this.host.pay) this.set(await this.host.pay(step, plan));
  }

  async enter(code: string): Promise<void> {
    this.set(await this.host.enter(code));
    this.plan(0);
  }

  /** `asked` is a click. Then the progress shows. */
  run(asked: boolean): Promise<void> {
    if (this.view.state !== 'on') return Promise.resolve();
    clearTimeout(this.timer);
    if (asked) this.set({ syncing: true });
    this.running ??= this.exchange().then((done) => {
      this.running = undefined;
      this.set({ syncing: false });
      this.plan(this.host.lively() ? talking : this.host.visible() ? this.delays.every : hidden);
      if (done) this.host.synced();
    });
    return this.running;
  }

  private async exchange(): Promise<boolean> {
    let done = false;
    try {
      for (let attempt = 0; attempt < attempts; attempt++) {
        const before = this.host.current();
        const { ticket, workspace, plan, billing } = await this.host.sync(before);
        if (plan) this.set({ plan, ...(billing ? { billing } : {}) });
        if (workspace && !(await this.host.replace(before, workspace))) continue;
        await this.host.keep(ticket);
        // Something was typed meanwhile, so it goes with the next round.
        if (!workspace && this.host.current() !== before) continue;
        break;
      }
      this.set({ error: '', last: new Date().toISOString() });
      done = true;
    } catch (error) {
      const message = messageOf(error);
      const account = await this.host.status().catch(() => undefined);
      this.set({ ...account, error: account?.error || message });
    }
    return done;
  }
}

import * as core from '@maxelle/core';
import type { Decision, Device, Workspace } from '@maxelle/core';

export interface ApprovedPhone {
  id: string;
  name: string;
  added: string;
  cloud?: boolean;
  /** The browser of this computer, and on top of that its whole screen. */
  watch?: boolean;
  screen?: boolean;
  /** It may also use what it sees. */
  control?: boolean;
}
export type LiveView = 'cloud' | 'watch' | 'screen' | 'control';

/** The runtime keeps the secrets and the list of used answers. None of them are read back. */
export interface ApprovalVault {
  list(): Promise<ApprovedPhone[]>;
  /** The text the phone has to scan. It is returned this once. */
  add(name: string, computer: Device): Promise<{ text: string; phones: ApprovedPhone[] }>;
  remove(id: string): Promise<ApprovedPhone[]>;
  allow(id: string, views: Record<LiveView, boolean>): Promise<ApprovedPhone[]>;
  marks(computer: string): Promise<string[]>;
  check(computer: string, decision: Decision): Promise<boolean>;
  /** False when unknown or already used. Recorded before it says true. */
  use(computer: string, decision: Decision): Promise<boolean>;
}

export interface ApprovalHost {
  device(): Device | undefined;
  current(): Workspace;
  update(change: (state: Workspace) => Workspace): Promise<unknown>;
  /** True once the service holds what this computer holds. */
  sync(): Promise<boolean>;
  /** Ids of the services connected on this computer. */
  services(): Promise<string[]>;
  /** Whether it can be started right now. */
  ready(roomId: string, messageId: string): boolean;
  carry(roomId: string, messageId: string, answer: string): Promise<void>;
  vault: ApprovalVault;
}

/** Carries out what an approved phone decided, at most once. */
export class Approvals {
  #host: ApprovalHost;
  #running: Promise<void> | undefined;
  #phones: ApprovedPhone[] | undefined;
  constructor(host: ApprovalHost) {
    this.#host = host;
  }

  /** As last read. Empty before `load`. */
  phones(): ApprovedPhone[] {
    return this.#phones ?? [];
  }
  get loaded(): boolean {
    return !!this.#phones;
  }
  async load(): Promise<void> {
    this.#phones = await this.#host.vault.list();
  }

  /** Returns what the phone has to scan. It is shown once. */
  async add(name: string): Promise<string> {
    const device = this.#host.device();
    if (!device) throw new Error('Turn on syncing first.');
    const { text, phones } = await this.#host.vault.add(name, device);
    this.#phones = phones;
    return text;
  }

  async remove(id: string): Promise<void> {
    this.#phones = await this.#host.vault.remove(id);
    await this.#publish();
  }

  /** Turns one view on or off. The whole screen includes the browser, and control needs a view. */
  async allow(id: string, view: LiveView): Promise<void> {
    const phone = this.phones().find((entry) => entry.id === id);
    if (!phone) return;
    const views = {
      cloud: !!phone.cloud,
      watch: !!phone.watch,
      screen: !!phone.screen,
      control: !!phone.control,
    };
    views[view] = !views[view];
    if (views.screen || views.control) views.watch ||= view !== 'watch';
    if (!views.watch) views.screen = views.control = false;
    this.#phones = await this.#host.vault.allow(id, views);
    await this.#publish();
  }

  /** So a phone knows what it may ask for. The computer decides again when it asks. */
  async #publish(): Promise<void> {
    const device = this.#host.device();
    if (!device) return;
    const marks = await this.#host.vault.marks(device.id);
    await this.#host.update((state) => core.setLiveGrant(state, device.id, marks));
  }

  tend(): Promise<void> {
    this.#running ??= this.#tend().finally(() => (this.#running = undefined));
    return this.#running;
  }

  async #judge(decision: Decision, device: Device, services: string[]) {
    return core.judgeDecision(this.#host.current(), decision, {
      computer: device,
      known: await this.#host.vault.check(device.id, decision),
      has: (service) => services.includes(service),
    });
  }

  async #tend(): Promise<void> {
    const host = this.#host;
    const device = host.device();
    if (!device) return;
    if (core.dropStaleDecisions(host.current()) !== host.current())
      await host.update((state) => core.dropStaleDecisions(state));
    const open = (host.current().decisions ?? []).filter(
      ({ state, by }) => state === 'waiting' || (state === 'claimed' && by?.id === device.id),
    );
    if (!open.length) return;
    const services = await host.services();
    let changed = false;
    for (const decision of open) {
      if (decision.state !== 'waiting') continue;
      const verdict = await this.#judge(decision, device, services);
      if (verdict.kind === 'leave') continue;
      changed = true;
      await host.update((state) =>
        verdict.kind === 'carry'
          ? core.claimDecision(state, decision.id, device)
          : verdict.kind === 'drop'
            ? core.dropDecision(state, decision.id)
            : core.refuseDecision(state, decision.id, verdict.reason),
      );
    }
    // Claimed first and carried out after: a take back or a second computer may have been faster.
    if (changed && !(await host.sync())) return;
    const mine = (host.current().decisions ?? []).filter(
      ({ state, by }) => state === 'claimed' && by?.id === device.id,
    );
    for (const decision of mine) await this.#carry(decision, device, services);
  }

  async #carry(decision: Decision, device: Device, services: string[]): Promise<void> {
    const host = this.#host;
    const refuse = (reason: string) =>
      host.update((state) => core.refuseDecision(state, decision.id, reason));
    const verdict = await this.#judge(decision, device, services);
    if (verdict.kind === 'leave') return;
    if (verdict.kind === 'refuse') await refuse(verdict.reason);
    else if (verdict.kind === 'drop')
      await host.update((state) => core.dropDecision(state, decision.id));
    else if (!host.ready(decision.roomId, decision.messageId)) return;
    // Written down before the call, so nothing runs it a second time.
    else if (!(await host.vault.use(device.id, decision)))
      await refuse('This answer was already used. Look at the card on your computer.');
    else
      try {
        await host.carry(decision.roomId, decision.messageId, decision.answer);
        await host.update((state) => core.dropDecision(state, decision.id));
      } catch (error) {
        await refuse(error instanceof Error ? error.message : String(error));
      }
    await host.sync();
  }
}

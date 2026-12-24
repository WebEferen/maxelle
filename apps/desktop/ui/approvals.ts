import * as core from '@maxelle/core';
import type { Decision, Device, Workspace } from '@maxelle/core';

export interface ApprovedPhone {
  id: string;
  name: string;
  added: string;
  secret: string;
}

export interface ApprovalHost {
  device(): Device | undefined;
  current(): Workspace;
  update(change: (state: Workspace) => Workspace): Promise<unknown>;
  /** True once the service holds what this computer holds. */
  sync(): Promise<boolean>;
  /** Ids of the services connected on this computer. */
  services(): Promise<string[]>;
  /** 'later' when it cannot start right now. */
  carry(roomId: string, messageId: string, answer: string): Promise<'done' | 'later'>;
  /** Stays on this computer: who may approve, and which answers were already used. */
  store: Pick<Storage, 'getItem' | 'setItem'>;
}

const phonesKey = 'maxelle.approval-phones';
const usedKey = 'maxelle.approvals-used';

/** Carries out what an approved phone decided, at most once. */
export class Approvals {
  #host: ApprovalHost;
  #running: Promise<void> | undefined;
  constructor(host: ApprovalHost) {
    this.#host = host;
  }

  #read<T>(key: string): T[] {
    try {
      const value: unknown = JSON.parse(this.#host.store.getItem(key) ?? '[]');
      return Array.isArray(value) ? (value as T[]) : [];
    } catch {
      return [];
    }
  }
  #write(key: string, value: unknown): void {
    this.#host.store.setItem(key, JSON.stringify(value));
  }

  phones(): ApprovedPhone[] {
    return this.#read<ApprovedPhone>(phonesKey);
  }

  /** Returns what the phone has to scan. It is shown once. */
  add(name: string, now = new Date()): string {
    const device = this.#host.device();
    if (!device) throw new Error('Turn on syncing first.');
    const secret = [...crypto.getRandomValues(new Uint8Array(32))]
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
    const phone = {
      id: crypto.randomUUID(),
      name: name.trim().slice(0, 40) || 'My phone',
      added: now.toISOString(),
      secret,
    };
    this.#write(phonesKey, [...this.phones(), phone].slice(-10));
    return core.approvalText({ computer: device, secret });
  }

  remove(id: string): void {
    this.#write(
      phonesKey,
      this.phones().filter((phone) => phone.id !== id),
    );
  }

  tend(): Promise<void> {
    this.#running ??= this.#tend().finally(() => (this.#running = undefined));
    return this.#running;
  }

  async #judge(decision: Decision, device: Device, services: string[]) {
    return core.judgeDecision(this.#host.current(), decision, {
      computer: device,
      secrets: this.phones().map((phone) => phone.secret),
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
    const used = this.#read<{ id: string; at: number }>(usedKey).filter(
      (entry) => Date.now() - entry.at < 2 * core.decisionLife,
    );
    if (verdict.kind === 'refuse') await refuse(verdict.reason);
    else if (verdict.kind === 'drop')
      await host.update((state) => core.dropDecision(state, decision.id));
    else if (used.some((entry) => entry.id === decision.id))
      await refuse('This answer was already used. Look at the card on your computer.');
    else {
      // Written down before the call, so nothing runs it a second time.
      this.#write(usedKey, [...used, { id: decision.id, at: Date.now() }]);
      try {
        if ((await host.carry(decision.roomId, decision.messageId, decision.answer)) === 'later')
          return this.#write(usedKey, used);
        await host.update((state) => core.dropDecision(state, decision.id));
      } catch (error) {
        await refuse(error instanceof Error ? error.message : String(error));
      }
    }
    await host.sync();
  }
}

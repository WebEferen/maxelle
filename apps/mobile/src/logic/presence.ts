/** Which of the person's computers are on, as far as this phone can tell. */
import type { Workspace } from '@maxelle/core';
import type { Peer } from '../../../../packages/sync/channel.js';
import type { Plan } from '../../../../packages/sync/plan.js';
import { computerHours } from '../../../../packages/sync/plan.js';

export type ComputerState = 'on' | 'off' | 'unknown';
export interface Computer {
  id: string;
  name: string;
  state: ComputerState;
  /** When this phone last saw it, once it is off. */
  seen?: number;
}
export interface Computers {
  list: Computer[];
  /** On when one of them is, off only when all of them are. */
  all: ComputerState;
}
export const noComputers: Computers = { list: [], all: 'unknown' };

/** A computer that drops out and comes right back was never off. */
export const grace = 15_000;

export function watchComputers(now: () => number = () => Date.now()) {
  let joined: number | undefined;
  const present = new Set<string>();
  const left = new Map<string, number>();
  const seen = new Map<string, number>();

  function state(id: string): ComputerState {
    if (joined === undefined) return 'unknown';
    if (present.has(id)) return 'on';
    const gone = left.get(id);
    if (now() - (gone ?? joined) > grace) return 'off';
    return gone === undefined ? 'unknown' : 'on';
  }

  return {
    /** Nothing while the channel is not joined. */
    peers(peers: Peer[] | undefined): void {
      const at = now();
      const next = new Set(
        peers?.filter(({ kind }) => kind === 'computer').map(({ device }) => device),
      );
      for (const id of present) {
        seen.set(id, at);
        if (!next.has(id)) left.set(id, at);
        present.delete(id);
      }
      for (const id of next) {
        present.add(id);
        left.delete(id);
        seen.set(id, at);
      }
      if (peers) joined ??= at;
      else {
        joined = undefined;
        left.clear();
      }
    },
    /** The computers of the synced copy, and one that is here before anything of it arrived. */
    read(workspace: Workspace): Computers {
      const names = new Map(
        (workspace.minds ?? [])
          .filter(({ device }) => !device.id.startsWith('cloud-'))
          .map(({ device }) => [device.id, device.name]),
      );
      for (const id of present) if (!names.has(id)) names.set(id, 'Computer');
      const list = [...names].map(([id, name]): Computer => {
        const is = state(id);
        const last = seen.get(id);
        return { id, name, state: is, ...(is === 'off' && last ? { seen: last } : {}) };
      });
      const all = list.some(({ state }) => state === 'on')
        ? 'on'
        : list.length && list.every(({ state }) => state === 'off')
          ? 'off'
          : 'unknown';
      return { list, all };
    },
    /** In how many milliseconds a state changes with nothing new arriving. */
    next(workspace: Workspace): number | undefined {
      if (joined === undefined) return undefined;
      const waits = this.read(workspace)
        .list.filter(({ id }) => !present.has(id))
        .map(({ id }) => (left.get(id) ?? joined!) + grace + 1 - now())
        .filter((wait) => wait > 0);
      return waits.length ? Math.min(...waits) : undefined;
    },
    remember(saved: unknown): void {
      for (const [id, at] of Object.entries((saved ?? {}) as Record<string, unknown>))
        if (typeof at === 'number' && !seen.has(id)) seen.set(id, at);
    },
    kept: (): Record<string, number> => Object.fromEntries(seen),
    forget(): void {
      seen.clear();
    },
  };
}

export const stateWords: Record<ComputerState, string> = {
  on: 'On',
  off: 'Off or asleep',
  unknown: 'Not known yet',
};

export function lastSeen(at: number, now: Date): string {
  const then = new Date(at);
  return then.toDateString() === now.toDateString()
    ? `Last seen at ${then.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`
    : `Last seen ${then.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`;
}

export function advice(all: ComputerState, cloudWork: boolean, plan: Plan): string {
  if (all === 'on')
    return 'Your computer is on. What needs a computer goes there first, and that uses no cloud hours.';
  if (all === 'unknown') return 'Maxelle cannot tell right now whether your computer is on.';
  if (cloudWork)
    return 'Maxelle in the cloud takes what needs a computer. This uses your cloud hours.';
  return computerHours[plan]
    ? 'Turn on your computer, or turn on work in the cloud in Settings.'
    : 'Turn on your computer, or turn on work in the cloud, which is part of Premium.';
}

/** The line under a question that waits, once no computer can take it. */
export const waitingOff = (inCloud: boolean): string =>
  inCloud
    ? 'Your computer is off or asleep. Maxelle in the cloud takes your message.'
    : 'Your computer is off or asleep. Your message waits for it.';

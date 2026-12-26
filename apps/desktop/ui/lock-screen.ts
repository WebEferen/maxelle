import * as core from '@maxelle/core';
import type { Workspace } from '@maxelle/core';

export interface LockUpdate {
  /** Which work or entry. It never leaves this computer as it is. */
  ref: string;
  event: 'update' | 'end';
  /** Missing on an end that takes it off the lock screen at once. */
  state?: {
    phase: 'working' | 'waiting' | 'done';
    done: number;
    total: number;
    since: number;
    shape: string;
  };
  begin?: true;
}

export interface LockHost {
  state(): Workspace;
  /** Something is being written here for this conversation. */
  working(roomId: string): boolean;
  send(update: LockUpdate): Promise<unknown>;
  now?: () => number;
  /** What the phones were told, so work that ended while Maxelle was closed is still ended there. */
  kept?: { read(): string | null; write(text: string): void };
}

/** A reply shorter than this needs nothing on a lock screen. */
export const longJobMs = 30_000;
/** Said again, so the phones do not take this computer for gone. */
const beatMs = 5 * 60_000;
/** How long an end that did not get through is tried again. */
const endingMs = 60 * 60_000;
const aheadMs = 8 * 60 * 60_000;

interface Job {
  since: number;
  team: boolean;
  /** A phone asked for it, and may be showing it already. */
  asked: boolean;
  said: string;
  at: number;
  /** The end that did not get through yet, and since when. */
  ending?: { update: LockUpdate; since: number };
}

/** Tells the phones how the work of this computer goes. To be called every few seconds. */
export class LockScreen {
  #host: LockHost;
  #jobs = new Map<string, Job>();
  #ahead = new Map<string, number>();
  /** The service does not push yet, so it is left alone for a while. */
  #closedUntil = 0;
  constructor(host: LockHost) {
    this.#host = host;
    try {
      this.#jobs = new Map(JSON.parse(host.kept?.read() || '[]') as [string, Job][]);
    } catch {
      // Phones let go of what nobody tells them about.
    }
  }

  #keep(): void {
    this.#host.kept?.write(JSON.stringify([...this.#jobs].filter(([, { said }]) => said)));
  }
  /** Tried again at the next look when it did not get through. */
  async #end(roomId: string, job: Job, update: LockUpdate, now: number): Promise<void> {
    job.ending ??= { update, since: now };
    const sent = await this.#send(job.ending.update, now);
    if (sent || now < this.#closedUntil || now - job.ending.since >= endingMs)
      this.#jobs.delete(roomId);
    this.#keep();
  }

  async look(): Promise<void> {
    const state = this.#host.state();
    const now = this.#host.now?.() ?? Date.now();
    const waiting = [...core.waitingCards(state), ...core.openQuestions(state)].map(
      ({ roomId }) => roomId,
    );
    for (const [id, job] of this.#jobs)
      if (!state.rooms.some((room) => room.id === id))
        await this.#end(id, job, { ref: 'work:' + id, event: 'end' }, now);
    for (const room of state.rooms) {
      const job = this.#jobs.get(room.id);
      const here = this.#host.working(room.id);
      if (!job && !here) continue;
      if (job?.ending && !here) {
        await this.#end(room.id, job, job.ending.update, now);
        continue;
      }
      if (job) delete job.ending;
      const { team } = room;
      const teams = team?.state === 'working' || team?.state === 'asked';
      const waits = waiting.includes(room.id) || team?.state === 'asked';
      const next = job ?? { since: now, team: false, asked: false, said: '', at: 0 };
      next.team ||= teams;
      next.asked ||= !!room.messages.findLast(({ role }) => role === 'user')?.ask;
      this.#jobs.set(room.id, next);
      const ref = 'work:' + room.id;
      if (next.team && team?.state === 'paused') {
        if (next.said) await this.#end(room.id, next, { ref, event: 'end' }, now);
        else this.#jobs.delete(room.id);
        continue;
      }
      const parts = teams ? team.parts : [];
      const total = parts.length;
      const done = parts.filter((part) => part.state === 'done').length;
      const shape = core.agentShape(
        parts.find((part) => part.state === 'doing')?.agentId ??
          team?.lead ??
          room.agentIds[0] ??
          '',
      );
      const told = { done, total, since: next.since, shape };
      if (!here && !waits) {
        const all = team && next.team ? team.parts.length : 0;
        if (next.said)
          await this.#end(
            room.id,
            next,
            {
              ref,
              event: 'end',
              state: { ...told, phase: 'done', done: all, total: all },
            },
            now,
          );
        else this.#jobs.delete(room.id);
        continue;
      }
      const long = now - next.since >= longJobMs;
      if (!next.team && !long && !next.asked) continue;
      const update: LockUpdate = {
        ref,
        event: 'update',
        state: { ...told, phase: waits ? 'waiting' : 'working' },
        ...(long ? { begin: true as const } : {}),
      };
      const said = JSON.stringify(update);
      if (said === next.said && now - next.at < beatMs) continue;
      if (await this.#send(update, now)) {
        next.said = said;
        next.at = now;
        this.#keep();
      }
    }
    await this.#entries(state, now);
  }

  /** An entry that moved or went away takes its countdown off the lock screen. */
  async #entries(state: Workspace, now: number): Promise<void> {
    const found = new Map<string, number>();
    const add = (ref: string, date: string, time: string) => {
      const start = new Date(`${date}T${time}`).getTime();
      if (start > now && start - now <= aheadMs) found.set(ref, start);
    };
    for (const event of state.events) add('next:event:' + event.id, event.date, event.start);
    for (const task of state.tasks)
      if (!task.done && task.date && task.time) add('next:task:' + task.id, task.date, task.time);
    const before = this.#ahead;
    this.#ahead = found;
    for (const [ref, start] of before)
      if (start > now && found.get(ref) !== start) await this.#send({ ref, event: 'end' }, now);
  }

  async #send(update: LockUpdate, now: number): Promise<boolean> {
    if (now < this.#closedUntil) return false;
    try {
      const answer = (await this.#host.send(update)) as { wait?: number } | undefined;
      // Held back by the service: the next look says the latest again.
      return !answer?.wait;
    } catch (error) {
      // The words of the service, which are all that comes through the desktop shell.
      if (String(error).includes('Live updates are not set up'))
        this.#closedUntil = now + 60 * 60_000;
      return false;
    }
  }
}

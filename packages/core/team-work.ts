import {
  goOnTeam,
  nextTeamTurn,
  pauseTeam,
  startPart,
  teamOf,
  teamStopAsked,
  type TeamPart,
} from './team.js';
import type { Workspace } from './types.js';

export interface TeamHost {
  state(): Workspace;
  commit(change: (state: Workspace) => Workspace): Promise<void>;
  /** Writes one message of the team. What came of it is in the run of the chat. */
  reply(roomId: string, agentId: string, part?: TeamPart): Promise<void>;
  /** Puts what the person wrote meanwhile into the chat. */
  words(roomId: string): Promise<void>;
  /** Why the last message did not come. Empty when the person stopped it. */
  trouble(roomId: string): string;
  /** How many may write at the same time in this chat. */
  together(roomId: string): number | Promise<number>;
  /** The message did not come, and still the work goes on at once. */
  sooner(roomId: string): boolean | Promise<boolean>;
  /** The work ended or waits for the person. */
  rests(roomId: string): void;
  render(): void;
  device(): string;
}

/** Lets the agents of a chat write until the lead is done. Parts that wait for nothing go together. */
export class TeamWork {
  #going = new Set<string>();
  #host: TeamHost;

  constructor(host: TeamHost) {
    this.#host = host;
  }

  going = (roomId: string): boolean => this.#going.has(roomId);

  async goOn(roomId: string): Promise<void> {
    await this.#host.commit((s) => goOnTeam(s, roomId, this.#host.device()));
    return this.run(roomId);
  }

  async run(roomId: string): Promise<void> {
    const host = this.#host;
    if (this.#going.has(roomId) || teamOf(host.state(), roomId)?.state !== 'working') return;
    this.#going.add(roomId);
    const pause = (note: string) => host.commit((s) => pauseTeam(s, roomId, note));
    const writing = new Map<number, Promise<void>>();
    let failed = false;
    const isDone = (id: number) =>
      teamOf(host.state(), roomId)?.parts.every((part) => part.id !== id || part.state === 'done');
    const write = async (part: TeamPart) => {
      try {
        await host.commit((s) => startPart(s, roomId, part.id));
        await host.reply(roomId, part.agentId, part);
        if (!isDone(part.id)) failed = true;
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        writing.delete(part.id);
      }
    };
    try {
      for (;;) {
        if (failed) {
          // The others finish what they write, so nothing of it is lost.
          await Promise.allSettled(writing.values());
          failed = false;
          if (await host.sooner(roomId)) continue;
          await pause(host.trouble(roomId));
          break;
        }
        await host.words(roomId);
        const most = await host.together(roomId);
        // Nothing may wait between this look and the start of the next parts.
        const room = host.state().rooms.find(({ id }) => id === roomId);
        if (teamStopAsked(room)) {
          await Promise.allSettled(writing.values());
          await pause('Stopped from another device.');
          break;
        }
        // Another device took the work over while this one was away.
        const { by } = room?.team ?? {};
        if (by && by !== host.device()) break;
        const turn = nextTeamTurn(room, new Set(writing.keys()), most);
        if (!turn) break;
        if (turn === 'limit') {
          await Promise.allSettled(writing.values());
          await pause(`They wrote ${room!.team!.replies} messages without an end. Go on?`);
          break;
        }
        if ('lead' in turn) {
          const before = room!.team!.replies;
          await host.reply(roomId, turn.lead);
          failed = (teamOf(host.state(), roomId)?.replies ?? 0) <= before;
          continue;
        }
        for (const part of turn.parts) writing.set(part.id, write(part));
        if (!writing.size) throw new Error('The parts of the team wait for each other.');
        await Promise.race(writing.values());
      }
    } catch (error) {
      await Promise.allSettled(writing.values());
      await pause(error instanceof Error ? error.message : 'The work stopped.');
    } finally {
      await Promise.allSettled(writing.values());
      this.#going.delete(roomId);
      host.render();
      host.rests(roomId);
    }
  }
}

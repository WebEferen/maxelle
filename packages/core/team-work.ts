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
  /** The message did not come, and still the work goes on at once. */
  sooner(roomId: string): boolean | Promise<boolean>;
  /** The work ended or waits for the person. */
  rests(roomId: string): void;
  render(): void;
  device(): string;
}

/** Lets the agents of a chat write in turn until the lead is done, one message at a time. */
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
    try {
      for (;;) {
        await host.words(roomId);
        const room = host.state().rooms.find(({ id }) => id === roomId);
        if (teamStopAsked(room)) {
          await pause('Stopped from another device.');
          break;
        }
        // Another device took the work over while this one was away.
        const { by } = room?.team ?? {};
        if (by && by !== host.device()) break;
        const turn = nextTeamTurn(room);
        if (!turn) break;
        if (turn === 'limit') {
          await pause(`They wrote ${room!.team!.replies} messages. Should they go on?`);
          break;
        }
        const { agentId, part } = turn;
        if (part) await host.commit((s) => startPart(s, roomId, part.id));
        const before = room!.team!.replies;
        await host.reply(roomId, agentId, part);
        if ((teamOf(host.state(), roomId)?.replies ?? 0) > before) continue;
        if (await host.sooner(roomId)) continue;
        await pause(host.trouble(roomId));
        break;
      }
    } catch (error) {
      await pause(error instanceof Error ? error.message : 'The work stopped.');
    } finally {
      this.#going.delete(roomId);
      host.render();
      host.rests(roomId);
    }
  }
}

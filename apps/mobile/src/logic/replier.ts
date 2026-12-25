import {
  bringsCompany,
  callTeam,
  canBeAsked,
  extractTeam,
  finishPart,
  modelFor,
  newId,
  pauseTeam,
  teamInstruction,
  teamOf,
  teamTurnInstruction,
  teamTurnMessage,
  TeamWork,
  type TeamPart,
  type Workspace,
} from '@maxelle/core';
import { otherAssistant } from '../../../../packages/providers/catalog.js';
import { loadParts, type FileStore } from './attachments.js';
import { keepReply, replyContext, visibleDraft, needsComputer } from './chat.js';
import {
  isProvider,
  planQuota,
  planReply,
  streamReply,
  type Options,
  type ProviderId,
} from './provider.js';
import type { ChatRequest } from '../../../../packages/sync/models.js';
import type { PhoneStore } from './store.js';

export interface Replying {
  /** Tells apart the parts of a team that are written at the same time. */
  key: string;
  agentId: string;
  draft: string;
}
export interface Trouble {
  agentIds: string[];
  text: string;
  /** Nothing can answer until a key is saved. */
  needsKey: boolean;
}
export interface RoomReply {
  replying?: Replying[];
  trouble?: Trouble;
}

export interface ReplierOptions {
  store: PhoneStore;
  key(provider: ProviderId): Promise<string | null>;
  /** Sends a request to the models of the plan. */
  planReady?: () => boolean;
  plan?: ((body: ChatRequest, signal?: AbortSignal) => Promise<Response>) | undefined;
  fetch: Options['fetch'];
  now?: () => Date;
  files?: FileStore;
  /** Passes the last question of a conversation to the computer. */
  /** This phone, as the owner of the work of a team. */
  device?: () => string;
  /** Resolves with true when a reply was lost because the app was put away, once it is back. */
  cameBack?: (since: number) => Promise<boolean>;
  handOver?: ((roomId: string, agentIds: readonly string[]) => Promise<void>) | undefined;
}

const mostWriters = 3;
const noKey =
  'No API key on this phone, so nothing answers here. Your message is saved. Add a key in Settings, or continue on your computer.';

/** What answers on this phone: the agent's own model, unless only the computer can run it. */
function phoneModel(workspace: Workspace, agentId: string, name: string) {
  const own = modelFor(workspace, agentId);
  // Another assistant runs on the computer. A cloud model must not answer in its name.
  if (otherAssistant(own.provider))
    throw new Error(`${name} runs on your computer, so only the computer can answer.`);
  // A local model was chosen so that nothing leaves the computer. The cloud must not step in.
  if (own.provider === 'ollama' && workspace.settings.provider !== 'ollama')
    throw new Error(`${name} uses a model on your computer, so only the computer can answer.`);
  // Who gets the data was chosen, so no other provider answers in the place of the plan.
  return isProvider(own.provider) || own.provider === planQuota.id ? own : workspace.settings;
}

/** Writes the replies of agents, one conversation at a time each. */
export class Replier {
  private rooms: Readonly<Record<string, RoomReply>> = {};
  private readonly stops = new Map<string, AbortController>();
  private readonly listeners = new Set<() => void>();
  private readonly options: ReplierOptions;

  readonly teams: TeamWork;
  private readonly asked = new Map<string, number>();
  private readonly stopped = new Set<string>();
  /** How many parts of a team are being written, by conversation. */
  private readonly writers = new Map<string, number>();

  constructor(options: ReplierOptions) {
    this.options = options;
    const { store, device = () => 'phone' } = options;
    this.teams = new TeamWork({
      state: () => store.view.workspace,
      commit: async (change) => void (await store.update(change)),
      reply: (roomId, agentId, part) => this.forTeam(roomId, agentId, part),
      // What the person writes is in the conversation already.
      words: async () => {},
      trouble: (roomId) => {
        const text = this.rooms[roomId]?.trouble?.text ?? '';
        this.set(roomId, {});
        return this.stopped.delete(roomId) ? '' : text || 'The reply did not come.';
      },
      together: () => mostWriters,
      sooner: async (roomId) =>
        !this.stopped.has(roomId) &&
        !!(await options.cameBack?.(this.asked.get(roomId) ?? Date.now())),
      rests: () => {},
      render: () => {},
      device,
    });
  }

  private async forTeam(roomId: string, agentId: string, part?: TeamPart): Promise<void> {
    const beside = this.writers.get(roomId) ?? 0;
    if (this.stops.has(roomId) && !(part && beside)) return;
    // One Stop ends everything being written here.
    const stop = this.stops.get(roomId) ?? new AbortController();
    this.stops.set(roomId, stop);
    this.writers.set(roomId, beside + 1);
    if (!beside) this.stopped.delete(roomId);
    this.asked.set(roomId, Date.now());
    const key = part ? String(part.id) : '';
    try {
      await this.one(roomId, agentId, stop.signal, false, true, part);
      this.wrote(roomId, key);
    } catch (error) {
      const text = error instanceof Error ? error.message : '';
      this.wrote(roomId, key, { agentIds: [], text, needsKey: false });
    } finally {
      const left = this.writers.get(roomId)! - 1;
      if (left) this.writers.set(roomId, left);
      else {
        this.writers.delete(roomId);
        this.stops.delete(roomId);
      }
    }
  }

  private writing(roomId: string, reply: Replying): void {
    const { replying = [], trouble } = this.rooms[roomId] ?? {};
    const known = replying.some(({ key }) => key === reply.key);
    this.set(roomId, {
      replying: known
        ? replying.map((entry) => (entry.key === reply.key ? reply : entry))
        : [...replying, reply],
      ...(trouble && replying.length ? { trouble } : {}),
    });
  }

  private wrote(roomId: string, key: string, trouble = this.rooms[roomId]?.trouble): void {
    const left = this.rooms[roomId]?.replying?.filter((entry) => entry.key !== key) ?? [];
    this.set(roomId, {
      ...(left.length ? { replying: left } : {}),
      ...(trouble ? { trouble } : {}),
    });
  }

  /** Lets a team go on here, also one that another device left. */
  async goOn(roomId: string): Promise<void> {
    if (this.teams.going(roomId)) return;
    await this.options.store.update((now) => pauseTeam(now, roomId));
    await this.teams.goOn(roomId);
  }

  /** Agents this phone can write for, besides the one that asks. */
  private async teammates(agentId: string) {
    const others = this.options.store.view.workspace.agents.filter(({ id }) => id !== agentId);
    const ready = await Promise.all(others.map(({ id }) => this.canAnswer([id])));
    return others.filter((_, index) => ready[index]);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  snapshot = (): Readonly<Record<string, RoomReply>> => this.rooms;

  private set(roomId: string, reply: RoomReply): void {
    this.rooms = { ...this.rooms, [roomId]: reply };
    for (const listener of this.listeners) listener();
  }

  /** Something other than a reply went wrong in this conversation. */
  fail(roomId: string, agentIds: readonly string[], text: string): void {
    this.set(roomId, { trouble: { agentIds: [...agentIds], text, needsKey: true } });
  }

  clear(roomId: string): void {
    if (!this.stops.has(roomId)) this.set(roomId, {});
  }

  stop(roomId: string): void {
    if (this.stops.has(roomId)) this.stopped.add(roomId);
    this.stops.get(roomId)?.abort();
  }

  /** Whether a model that was chosen for these agents can be used from this phone. */
  async canAnswer(agentIds: readonly string[]): Promise<boolean> {
    const { workspace } = this.options.store.view;
    for (const id of agentIds)
      try {
        const { provider } = phoneModel(workspace, id, '');
        const ready =
          provider === planQuota.id
            ? this.options.planReady?.()
            : isProvider(provider) && (await this.options.key(provider));
        if (!ready) return false;
      } catch {
        return false;
      }
    return true;
  }

  /** Named agents answer one after another, so each sees what the previous one said. */
  async answer(roomId: string, agentIds: readonly string[], handsOver = false): Promise<void> {
    if (this.stops.has(roomId)) return;
    const stop = new AbortController();
    this.stops.set(roomId, stop);
    const left = [...agentIds];
    try {
      while (left.length) {
        if (await this.one(roomId, left[0]!, stop.signal, handsOver)) {
          this.set(roomId, {});
          return await this.options.handOver?.(roomId, left);
        }
        left.shift();
        if (teamOf(this.options.store.view.workspace, roomId)?.state === 'working') break;
      }
      this.set(roomId, {});
    } catch (error) {
      const text = error instanceof Error ? error.message : 'The reply did not work.';
      this.set(roomId, { trouble: { agentIds: left, text, needsKey: text === noKey } });
    } finally {
      this.stops.delete(roomId);
    }
    // One of them started a team, which goes on by itself.
    await this.teams.run(roomId);
  }

  /** True when the computer has to do it. Nothing is saved then. */
  private async one(
    roomId: string,
    agentId: string,
    signal: AbortSignal,
    handsOver: boolean,
    inTeam = false,
    part?: TeamPart,
  ): Promise<boolean> {
    const { store, now = () => new Date() } = this.options;
    const workspace: Workspace = store.view.workspace;
    const room = workspace.rooms.find((entry) => entry.id === roomId);
    const agent = workspace.agents.find((entry) => entry.id === agentId);
    if (!room || !agent) throw new Error('This conversation no longer exists.');
    const { provider, model } = phoneModel(workspace, agentId, agent.name);
    const plan = provider === planQuota.id ? this.options.plan : undefined;
    const key = isProvider(provider) ? await this.options.key(provider) : null;
    if (!plan && !key) throw new Error(noKey);
    const writer = part ? String(part.id) : '';
    this.writing(roomId, { key: writer, agentId, draft: '' });
    const { files } = this.options;
    const loaded = files ? await loadParts(room.messages.slice(-32), files) : undefined;
    const all = await this.teammates(agentId);
    const others = part ? canBeAsked(workspace, roomId, all) : all;
    const run = teamOf(workspace, roomId);
    const heard = room.messages.findLast(({ role }) => role === 'user')?.id ?? '';
    const team =
      inTeam && run
        ? {
            instruction: teamTurnInstruction(workspace, run, others, part),
            next: teamTurnMessage(workspace, part),
          }
        : { instruction: teamInstruction(agent, others) };
    const { read, ...context } = replyContext(
      workspace,
      room,
      agent,
      now(),
      loaded,
      handsOver,
      team,
    );
    const onText = (text: string) =>
      this.writing(roomId, { key: writer, agentId, draft: visibleDraft(text) });
    const reply = plan
      ? await planReply({ model, ...context }, plan, { signal, onText })
      : await streamReply(
          { provider: provider as ProviderId, model, key: key!, ...context },
          { fetch: this.options.fetch, signal, onText },
        );
    if (handsOver && needsComputer(reply)) return true;
    let missed = false;
    await store.update((current) => {
      const { text, call } = extractTeam(reply);
      const said = text.startsWith(agent.name + ':') ? text.slice(agent.name.length + 1) : text;
      const words =
        said.trim() ||
        (call
          ? part
            ? 'I need to ask something first.'
            : 'Here is the next step for the team.'
          : '');
      const kept = keepReply(current, roomId, agentId, words, now(), read, inTeam);
      missed = kept.missed && !inTeam;
      if (part)
        return finishPart(
          kept.workspace,
          roomId,
          part.id,
          call,
          others.map(({ id }) => id),
        );
      return callTeam(kept.workspace, roomId, call, {
        agentId,
        id: newId(),
        heard,
        by: this.options.device?.() ?? 'phone',
        among: others.map(({ id }) => id),
        needYes: (ids) => ids.some((id) => bringsCompany(current, roomId, id)),
      });
    });
    if (missed) throw new Error('Nothing was added to your plan. Say the day and time once more.');
    return false;
  }
}

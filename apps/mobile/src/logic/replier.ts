import {
  bringsCompany,
  callTeam,
  canBeAsked,
  extractNearby,
  extractPermit,
  extractTeam,
  finishPart,
  nearbyResults,
  newId,
  pauseTeam,
  remindsInVain,
  setPermit,
  teamInstruction,
  teamOf,
  teamTurnInstruction,
  teamTurnMessage,
  TeamWork,
  tidyBlocks,
  type AskedPermit,
  type MessageNearby,
  type TeamPart,
  type Workspace,
} from '@maxelle/core';
import { loadParts, type FileStore } from './attachments.js';
import { keepReply, replyContext, visibleDraft, needsComputer } from './chat.js';
import type { NearbyPlace, NearbySearch } from './nearby.js';
import { planQuota, planReply, planStrength, type Turn } from './provider.js';
import { strengthOf, type ChatRequest } from '../../../../packages/sync/models.js';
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
  /** Something in Settings has to change first. */
  needsSetup: boolean;
}
/** A question that waits for a yes before anything of it goes to OpenAI or Anthropic. */
export interface Consent {
  agentIds: string[];
  handsOver: boolean;
  team?: boolean;
  /** The person said "Not now" and nobody else took the question. */
  declined?: boolean;
}
export interface RoomReply {
  replying?: Replying[];
  trouble?: Trouble;
  consent?: Consent;
}

export interface ReplierOptions {
  store: PhoneStore;
  /** Sends a request to the models of the plan. */
  planReady?: () => boolean;
  plan?: ((body: ChatRequest, signal?: AbortSignal) => Promise<Response>) | undefined;
  /** The person's yes. Without it nothing goes to the models. */
  allowed: () => boolean;
  now?: () => Date;
  files?: FileStore;
  /** Passes the last question of a conversation to the computer. */
  /** This phone, as the owner of the work of a team. */
  device?: () => string;
  /** The map around this phone. */
  nearby?: NearbySearch;
  /** Permissions an agent may ask for that are missing here. */
  missing?: () => Promise<AskedPermit[]>;
  /** Resolves with true when a reply was lost because the app was put away, once it is back. */
  cameBack?: (since: number) => Promise<boolean>;
  handOver?: ((roomId: string, agentIds: readonly string[]) => Promise<void>) | undefined;
}

const mostWriters = 3;
const mostSearches = 3;
const noPlan =
  'This phone cannot answer with this account now. Your message is saved. Connect your computer in Settings, so it can answer.';
const noConsent = 'Allow sending to OpenAI or Anthropic, so this phone can answer.';

/** The phone answers with the plan. Any other model was chosen on a computer and stays there. */
function phoneModel(workspace: Workspace, agentId: string, name: string) {
  const own = workspace.agents.find(({ id }) => id === agentId)?.model;
  if (own && own.provider !== planQuota.id)
    throw new Error(`${name} uses a model of your computer, so only the computer can answer.`);
  return own ?? { provider: planQuota.id, model: planQuota.model };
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
      this.wrote(roomId, key, { agentIds: [], text, needsSetup: false });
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
    const lead = teamOf(this.options.store.view.workspace, roomId)?.lead;
    if (lead && !this.options.allowed() && this.able([lead]))
      return this.set(roomId, { consent: { agentIds: [lead], handsOver: false, team: true } });
    await this.options.store.update((now) => pauseTeam(now, roomId));
    await this.teams.goOn(roomId);
  }

  /** Agents this phone can write for, besides the one that asks. */
  private teammates(agentId: string) {
    return this.options.store.view.workspace.agents.filter(
      ({ id }) => id !== agentId && this.canAnswer([id]),
    );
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
  fail(roomId: string, agentIds: readonly string[], text: string, needsSetup = true): void {
    this.set(roomId, { trouble: { agentIds: [...agentIds], text, needsSetup } });
  }

  clear(roomId: string): void {
    if (!this.stops.has(roomId)) this.set(roomId, {});
  }

  stop(roomId: string): void {
    if (this.stops.has(roomId)) this.stopped.add(roomId);
    this.stops.get(roomId)?.abort();
  }

  stopAll(): void {
    for (const roomId of this.stops.keys()) this.stop(roomId);
  }

  /** "Not now", when nobody else can take the question. */
  decline(roomId: string, declined = true): void {
    const consent = this.rooms[roomId]?.consent;
    if (consent) this.set(roomId, { consent: { ...consent, declined } });
  }

  /** What waited for the yes starts by itself. */
  resume(): void {
    for (const [roomId, { consent }] of Object.entries(this.rooms)) {
      if (!consent) continue;
      this.set(roomId, {});
      void (consent.team
        ? this.goOn(roomId)
        : this.answer(roomId, consent.agentIds, consent.handsOver));
    }
  }

  /** Whether this phone may answer for these agents now. */
  canAnswer(agentIds: readonly string[]): boolean {
    return this.options.allowed() && this.able(agentIds);
  }

  /** Whether a model that was chosen for these agents can be used from this phone. */
  able(agentIds: readonly string[]): boolean {
    const { workspace } = this.options.store.view;
    if (!this.options.plan || !this.options.planReady?.()) return false;
    return agentIds.every((id) => {
      const own = workspace.agents.find((agent) => agent.id === id)?.model;
      return !own || own.provider === planQuota.id;
    });
  }

  /** Named agents answer one after another, so each sees what the previous one said. */
  async answer(roomId: string, agentIds: readonly string[], handsOver = false): Promise<void> {
    if (this.stops.has(roomId)) return;
    if (!this.options.allowed() && this.able(agentIds))
      return this.set(roomId, { consent: { agentIds: [...agentIds], handsOver } });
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
      if (text === noConsent) return this.set(roomId, { consent: { agentIds: left, handsOver } });
      this.set(roomId, { trouble: { agentIds: left, text, needsSetup: text === noPlan } });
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
    const { store, nearby, now = () => new Date() } = this.options;
    const workspace: Workspace = store.view.workspace;
    const room = workspace.rooms.find((entry) => entry.id === roomId);
    const agent = workspace.agents.find((entry) => entry.id === agentId);
    if (!room || !agent) throw new Error('This conversation no longer exists.');
    const { model } = phoneModel(workspace, agentId, agent.name);
    const { plan } = this.options;
    if (!plan || !this.options.planReady?.()) throw new Error(noPlan);
    const writer = part ? String(part.id) : '';
    this.writing(roomId, { key: writer, agentId, draft: '' });
    const { files } = this.options;
    const loaded = files ? await loadParts(room.messages.slice(-32), files) : undefined;
    const all = this.teammates(agentId);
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
    const off = inTeam ? [] : ((await this.options.missing?.()) ?? []);
    const { read, ...context } = replyContext(
      workspace,
      room,
      agent,
      now(),
      loaded,
      handsOver,
      team,
      !!nearby?.platform.nearby,
      off,
    );
    const onText = (text: string) =>
      this.writing(roomId, { key: writer, agentId, draft: visibleDraft(text) });
    // The phone has no way to hand work over halfway, so it is decided before the first word.
    let strength = model;
    const ask = async (messages: Turn[]) => {
      // Asked again before each request: the yes can be taken back at any time.
      if (!this.options.allowed()) throw new Error(noConsent);
      const reply = await planReply({ model: strength, ...context, messages }, plan, {
        signal,
        onText,
      });
      return tidyBlocks(reply);
    };
    if (strengthOf(model) === 'auto') {
      if (!this.options.allowed()) throw new Error(noConsent);
      strength = await planStrength(context.messages, plan, signal);
    }
    let { messages } = context;
    let reply = await ask(messages);
    let looked: MessageNearby | undefined;
    let around: NearbyPlace[] = [];
    let unplaced = false;
    for (let left = mostSearches; left; left--) {
      const { nearby: request } = extractNearby(reply);
      const result = request && (await nearby?.forAgent(request));
      if (!request) break;
      if (!result) {
        unplaced = !!nearby?.platform.nearby && !(await nearby.allowed());
        break;
      }
      signal.throwIfAborted();
      looked = request;
      around = result.places;
      messages = [
        ...messages,
        { role: 'assistant', content: reply },
        { role: 'user', content: nearbyResults(result.here, around.slice(0, 10), left > 1) },
      ];
      reply = await ask(messages);
    }
    if (looked || unplaced) reply = extractNearby(reply).text;
    if (handsOver && needsComputer(reply)) return true;
    const asked = extractPermit(reply, off);
    reply = asked.text;
    let missed: ReturnType<typeof keepReply>['missed'];
    await store.update((current) => {
      const { text, call } = extractTeam(reply);
      const said = text.startsWith(agent.name + ':') ? text.slice(agent.name.length + 1) : text;
      const words =
        said.trim() ||
        (call
          ? part
            ? 'I need to ask something first.'
            : 'Here is the next step for the team.'
          : unplaced
            ? 'I need to know where you are for this.'
            : asked.need
              ? 'I need your permission for this.'
              : '');
      const saved = keepReply(
        current,
        roomId,
        agentId,
        words,
        now(),
        read,
        inTeam,
        around.length ? looked : undefined,
      );
      // Before the message shows, so its card does not search again.
      if (around.length) nearby?.keep(saved.id, around);
      missed = inTeam ? undefined : saved.missed;
      const plan = saved.workspace.rooms
        .find(({ id }) => id === roomId)
        ?.messages.find(({ id }) => id === saved.id)?.plan;
      const kind = unplaced
        ? 'location'
        : (asked.need ??
          (off.includes('notifications') && remindsInVain(current, plan, 'phone')
            ? 'notifications'
            : undefined));
      if (kind)
        saved.workspace = setPermit(saved.workspace, roomId, saved.id, {
          state: 'asked',
          kind,
          device: 'phone',
        });
      if (part)
        return finishPart(
          saved.workspace,
          roomId,
          part.id,
          call,
          others.map(({ id }) => id),
        );
      return callTeam(saved.workspace, roomId, call, {
        agentId,
        id: newId(),
        heard,
        by: this.options.device?.() ?? 'phone',
        among: others.map(({ id }) => id),
        needYes: (ids) => ids.some((id) => bringsCompany(current, roomId, id)),
      });
    });
    if (missed)
      throw new Error(
        missed === 'plan'
          ? 'Nothing was added to your plan. Say the day and time once more.'
          : 'The automation was not added. Say the days, the time and what to do once more.',
      );
    return false;
  }
}

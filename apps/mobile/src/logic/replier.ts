import { modelFor, type Workspace } from '@maxelle/core';
import { otherAssistant } from '../../../../packages/providers/catalog.js';
import { loadParts, type FileStore } from './attachments.js';
import { keepReply, replyContext, visibleDraft } from './chat.js';
import { isProvider, streamReply, type Options, type ProviderId } from './provider.js';
import type { PhoneStore } from './store.js';

export interface Replying {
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
  replying?: Replying;
  trouble?: Trouble;
}

export interface ReplierOptions {
  store: PhoneStore;
  key(provider: ProviderId): Promise<string | null>;
  fetch: Options['fetch'];
  now?: () => Date;
  files?: FileStore;
}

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
  // Who gets the data was chosen on the computer, so no other provider answers in its place.
  if (own.provider === 'maxelle')
    throw new Error(`${name} uses Maxelle models, so only the computer can answer.`);
  return isProvider(own.provider) ? own : workspace.settings;
}

/** Writes the replies of agents, one conversation at a time each. */
export class Replier {
  private rooms: Readonly<Record<string, RoomReply>> = {};
  private readonly stops = new Map<string, AbortController>();
  private readonly listeners = new Set<() => void>();
  private readonly options: ReplierOptions;

  constructor(options: ReplierOptions) {
    this.options = options;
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
    this.stops.get(roomId)?.abort();
  }

  /** Named agents answer one after another, so each sees what the previous one said. */
  async answer(roomId: string, agentIds: readonly string[]): Promise<void> {
    if (this.stops.has(roomId)) return;
    const stop = new AbortController();
    this.stops.set(roomId, stop);
    const left = [...agentIds];
    try {
      while (left.length) {
        await this.one(roomId, left[0]!, stop.signal);
        left.shift();
      }
      this.set(roomId, {});
    } catch (error) {
      const text = error instanceof Error ? error.message : 'The reply did not work.';
      this.set(roomId, { trouble: { agentIds: left, text, needsKey: text === noKey } });
    } finally {
      this.stops.delete(roomId);
    }
  }

  private async one(roomId: string, agentId: string, signal: AbortSignal): Promise<void> {
    const { store, now = () => new Date() } = this.options;
    const workspace: Workspace = store.view.workspace;
    const room = workspace.rooms.find((entry) => entry.id === roomId);
    const agent = workspace.agents.find((entry) => entry.id === agentId);
    if (!room || !agent) throw new Error('This conversation no longer exists.');
    const { provider, model } = phoneModel(workspace, agentId, agent.name);
    const key = isProvider(provider) ? await this.options.key(provider) : null;
    if (!isProvider(provider) || !key) throw new Error(noKey);
    this.set(roomId, { replying: { agentId, draft: '' } });
    const { files } = this.options;
    const loaded = files ? await loadParts(room.messages.slice(-32), files) : undefined;
    const { read, ...context } = replyContext(workspace, room, agent, now(), loaded);
    const reply = await streamReply(
      { provider, model, key, ...context },
      {
        fetch: this.options.fetch,
        signal,
        onText: (text) => this.set(roomId, { replying: { agentId, draft: visibleDraft(text) } }),
      },
    );
    let missed = false;
    await store.update((current) => {
      const kept = keepReply(current, roomId, agentId, reply, now(), read);
      missed = kept.missed;
      return kept.workspace;
    });
    if (missed) throw new Error('Nothing was added to your plan. Say the day and time once more.');
  }
}

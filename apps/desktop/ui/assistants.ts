import type { Message, Room } from '@maxelle/core';
import type { AssistantStatus } from '@maxelle/desktop-platform';
import { otherAssistants, type OtherAssistant } from '@maxelle/providers/catalog';

export const onlyYourWords = (name: string) =>
  `Only what you write in this conversation is sent to ${name}. Files, memory and connected services are not.`;

/** Stands in for the reply wherever Maxelle reads messages. */
export const outsideNote = (name: string) =>
  `Reply from ${name}. Open the conversation on your computer to read it.`;

const limit = 18000;

/**
 * What the person wrote since this assistant last answered here, oldest first. Before its first
 * answer that is only the newest message: the ones above were written before it was asked. Nothing
 * an agent, a schedule or a tool wrote is ever part of it.
 */
export function unsentWords(room: Room, agentId: string): string[] {
  const said: string[] = [];
  let budget = limit;
  for (let at = room.messages.length - 1; at >= 0 && said.length < 32 && budget > 0; at--) {
    const message: Message = room.messages[at]!;
    if (message.agentId === agentId && message.outside) return said;
    if (message.role !== 'user' || message.automated || !message.text.trim()) continue;
    const text = message.text.slice(0, budget);
    budget -= text.length;
    said.unshift(text);
  }
  const answered = room.messages.some((m) => m.agentId === agentId && m.outside);
  return answered ? said : said.slice(-1);
}

export interface AssistantsBridge {
  statuses(): Promise<AssistantStatus[]>;
  connect(id: string, address: string, key: string): Promise<void>;
  disconnect(id: string): Promise<void>;
}

/** The connections shown in Settings. */
export class OtherAssistants {
  private statuses: AssistantStatus[] | undefined;
  private loading = false;
  private asked = 0;
  private readonly bridge: AssistantsBridge | undefined;
  private readonly changed: () => void;

  constructor(bridge: AssistantsBridge | undefined, changed: () => void) {
    this.bridge = bridge;
    this.changed = changed;
  }

  get view():
    | { assistant: OtherAssistant; address: string; connected: boolean; reachable: boolean }[]
    | undefined {
    if (!this.bridge) return undefined;
    return otherAssistants.map((assistant) => {
      const status = this.statuses?.find(({ id }) => id === assistant.id);
      return {
        assistant,
        address: status?.address || assistant.address,
        connected: status?.connected === true,
        reachable: status?.reachable !== false,
      };
    });
  }

  /** Settings calls it every time the page is drawn, so it asks again only after a while. */
  load(): void {
    if (this.loading || !this.bridge || Date.now() - this.asked < 30_000) return;
    this.loading = true;
    this.refresh()
      .catch(() => {})
      .finally(() => (this.loading = false));
  }

  private async refresh(): Promise<void> {
    this.asked = Date.now();
    const next = await this.bridge!.statuses();
    const same = JSON.stringify(next) === JSON.stringify(this.statuses);
    this.statuses = next;
    if (!same) this.changed();
  }

  async connect(id: string, address: string, key: string): Promise<void> {
    await this.bridge!.connect(id, address, key);
    await this.refresh();
  }

  async disconnect(id: string): Promise<void> {
    await this.bridge!.disconnect(id);
    await this.refresh();
  }
}

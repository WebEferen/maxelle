import * as core from '@maxelle/core';
import type { Workspace } from '@maxelle/core';

export interface Push {
  id: string;
  kind: 'answer' | 'waiting';
  roomId: string;
}

/**
 * What this computer tells the phones at once. The service rings once for each event, so two
 * computers that both see it do no harm.
 */
export class Pushes {
  #send: (push: Push) => Promise<unknown>;
  #told = new Set<string>();
  #since: number;
  constructor(send: (push: Push) => Promise<unknown>, now = new Date()) {
    this.#send = send;
    this.#since = now.getTime();
  }

  async tell(push: Push): Promise<void> {
    if (this.#told.has(push.id)) return;
    this.#told.add(push.id);
    // Not set up, or no network: the phone finds it when it next syncs.
    await this.#send(push).catch(() => {});
  }

  /** Cards and questions that appeared since this computer started. */
  async waiting(state: Workspace): Promise<void> {
    const cards = core
      .waitingCards(state)
      .map(({ roomId, message }) => ({ id: message.id, roomId, at: message.createdAt }));
    const questions = core.openQuestions(state);
    for (const { id, roomId, at } of [...cards, ...questions])
      if (Date.parse(at) >= this.#since) await this.tell({ id, roomId, kind: 'waiting' });
  }
}

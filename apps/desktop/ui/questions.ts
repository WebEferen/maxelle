import * as core from '@maxelle/core';
import type { Device, TaskQuestion, Workspace } from '@maxelle/core';

export interface QuestionHost {
  device(): Device | undefined;
  /** Whether a phone could answer it. */
  wanted(): Promise<boolean>;
  current(): Workspace;
  update(change: (state: Workspace) => Workspace): Promise<unknown>;
}
export type Question = Omit<TaskQuestion, 'at' | 'by'>;

/**
 * Questions of things running here, put where an approved phone can read them. Anything that
 * runs and has to ask (a browser task, a command) opens one and closes it when it ends.
 */
export class Questions {
  #host: QuestionHost;
  #open = new Map<string, (value: string) => Promise<void>>();
  constructor(host: QuestionHost) {
    this.#host = host;
  }

  async open(question: Question, answer: (value: string) => Promise<void>): Promise<void> {
    this.#open.set(question.id, answer);
    const by = this.#host.device();
    // Closed while this was looked up: nothing to show.
    if (!by || !(await this.#host.wanted()) || !this.#open.has(question.id)) return;
    const at = new Date().toISOString();
    await this.#host.update((state) => core.askQuestion(state, { ...question, at, by }));
  }

  async close(id: string): Promise<void> {
    this.#open.delete(id);
    await this.#host.update((state) => core.closeQuestion(state, id));
  }

  async answer(id: string, value: string): Promise<void> {
    const answer = this.#open.get(id);
    if (!answer) throw new Error('This question is closed.');
    await answer(value);
  }

  /** Those of this computer that nothing here waits on were left by an app that closed. */
  async tidy(): Promise<void> {
    const mine = this.#host.device()?.id;
    for (const { id, by } of this.#host.current().questions ?? [])
      if (by.id === mine && !this.#open.has(id))
        await this.#host.update((state) => core.closeQuestion(state, id));
  }
}

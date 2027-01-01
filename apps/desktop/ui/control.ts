import {
  controlBanner,
  focusVeil,
  controlAnswer,
  controlStart,
  controlStatus,
  controlStop,
  type ControlStatus,
} from '@maxelle/desktop-platform';
import type { ControlTarget } from '@maxelle/core';
import type { ModelTurn } from '@maxelle/providers/registry';

const pollMs = 300;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface LiveControl {
  target: ControlTarget;
  status: ControlStatus;
}

/**
 * The status window takes one change after another. Sent side by side, a late "show" could win
 * over the last "hide" and leave the window there with nothing running.
 */
let banner: Promise<unknown> = Promise.resolve();
export const showBanner = (state: Record<string, unknown> | null): Promise<unknown> =>
  (banner = banner.then(() => controlBanner(state)).catch(() => {}));

/** Runs one task at a time and keeps its latest state for the screen. */
export class ControlRunner {
  #live = new Map<string, LiveControl>();
  #changed: (roomId: string) => void;
  #asked: (roomId: string, ask?: ControlStatus['ask']) => void;
  /** The person approves small steps of this chat ahead. */
  #ahead: (roomId: string) => boolean;
  constructor(
    changed: (roomId: string) => void,
    asked: (roomId: string, ask?: ControlStatus['ask']) => void = () => {},
    ahead: (roomId: string) => boolean = () => false,
  ) {
    this.#ahead = ahead;
    this.#changed = changed;
    this.#asked = asked;
  }

  /** The one task that uses the browser. */
  browsing(): LiveControl | undefined {
    return this.#using('browser');
  }
  /** The one task that uses the cloud computer. */
  remote(): LiveControl | undefined {
    return this.#using('cloud');
  }
  #using(target: ControlTarget): LiveControl | undefined {
    return [...this.#live.values()].find((live) => live.target === target);
  }

  of(roomId: string): LiveControl | undefined {
    return this.#live.get(roomId);
  }

  async run(roomId: string, target: ControlTarget, turn: ModelTurn): Promise<ControlStatus> {
    const { id } = await controlStart(target, turn);
    let status: ControlStatus = { id, state: 'running', steps: [], work: [], text: '' };
    let shown = '';
    let veiled = false;
    let asking: string | undefined;
    try {
      while (status.state === 'running' || status.state === 'waiting') {
        if (status.ask?.minor && this.#ahead(roomId)) {
          await controlAnswer(id, status.ask.id, true);
          status = await controlStatus(id);
          continue;
        }
        if (status.ask?.id !== asking) {
          asking = status.ask?.id;
          this.#asked(roomId, status.ask);
        }
        if (veiled !== !!status.clear) {
          veiled = !!status.clear;
          shown = '';
          await Promise.allSettled([focusVeil(veiled), ...(veiled ? [showBanner(null)] : [])]);
        }
        const next = JSON.stringify([
          status.state,
          status.work.at(-1),
          status.ask?.id,
          status.held,
        ]);
        if (next !== shown && !veiled) {
          shown = next;
          this.#live.set(roomId, { target, status });
          this.#changed(roomId);
          void showBanner({
            target,
            step: status.steps.at(-1) ?? 'Thinking',
            ...(status.held ? { held: true } : {}),
            ...(status.ask ? { ask: status.ask.text, kind: status.ask.kind } : {}),
          });
        }
        await pause(pollMs);
        status = await controlStatus(id);
      }
      return status;
    } finally {
      if (asking) this.#asked(roomId);
      this.#live.delete(roomId);
      if (veiled) void focusVeil(false).catch(() => {});
      void showBanner(null);
    }
  }

  /** An answer to one question, and to no later one. */
  async answerAsk(ask: string, allowed: boolean): Promise<void> {
    for (const [roomId, live] of this.#live) {
      if (live.status.ask?.id !== ask) continue;
      await controlAnswer(live.status.id, ask, allowed);
      this.#live.set(roomId, {
        ...live,
        status: { ...live.status, state: 'running', ask: undefined },
      });
      return this.#changed(roomId);
    }
    throw new Error('This question was already answered.');
  }

  /** Buttons in the chat and in the status window end up here. */
  async answer(answer: string): Promise<void> {
    for (const [roomId, live] of this.#live) {
      const { status } = live;
      if (answer === 'stop') await controlStop(status.id);
      else if (status.ask) {
        await controlAnswer(status.id, status.ask.id, answer === 'allow');
        this.#live.set(roomId, {
          ...live,
          status: { ...status, state: 'running', ask: undefined },
        });
      }
      this.#changed(roomId);
    }
  }
}

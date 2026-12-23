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

/** Runs one task at a time and keeps its latest state for the screen. */
export class ControlRunner {
  #live = new Map<string, LiveControl>();
  #changed: (roomId: string) => void;
  constructor(changed: (roomId: string) => void) {
    this.#changed = changed;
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
    try {
      while (status.state === 'running' || status.state === 'waiting') {
        if (veiled !== !!status.clear) {
          veiled = !!status.clear;
          shown = '';
          await Promise.allSettled([focusVeil(veiled), ...(veiled ? [controlBanner(null)] : [])]);
        }
        const next = JSON.stringify([status.state, status.work.at(-1), status.ask?.id]);
        if (next !== shown && !veiled) {
          shown = next;
          this.#live.set(roomId, { target, status });
          this.#changed(roomId);
          void controlBanner({
            target,
            step: status.steps.at(-1) ?? 'Thinking',
            ...(status.ask ? { ask: status.ask.text, kind: status.ask.kind } : {}),
          }).catch(() => {});
        }
        await pause(pollMs);
        status = await controlStatus(id);
      }
      return status;
    } finally {
      this.#live.delete(roomId);
      if (veiled) void focusVeil(false).catch(() => {});
      void controlBanner(null).catch(() => {});
    }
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

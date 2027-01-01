// What a phone of the person may touch on this computer: its whole screen or the browser of
// Maxelle. The person is acting, so passwords may be typed, but the closed apps stay closed.
import { ToolError } from './contracts.js';
import type { Browser } from './browser.js';
import type { Computer } from './computer.js';
import type { LiveSurface } from './live.js';
import type { Turns } from './cloud.js';

export type Hands = Omit<LiveSurface, 'film'>;

export function screenHands(computer: Computer): Hands {
  return {
    begin: (touched) => computer.phoneStarts(touched),
    at: (x, y) => computer.phoneTarget({ x, y }),
    focused: () => computer.phoneTarget(),
    input: (input) => computer.phoneInput(input),
    release: () => computer.phoneStops(),
  };
}

export function browserHands(browser: Browser): Hands {
  return {
    at: (x, y) => browser.target({ x, y }),
    focused: () => browser.target(),
    async input(input) {
      if (input.kind === 'up') {
        if (input.button === 'right') return;
        return browser.tap(input);
      }
      if (input.kind === 'wheel') return browser.wheel(input);
      if (input.kind === 'text') return browser.write(input.text);
      if (input.kind !== 'key' || !input.down) return;
      if (!/^(?:Enter|Backspace|Tab|Escape)$/.test(input.key))
        throw new ToolError('A phone cannot press this key.');
      return browser.key(input.key.toLowerCase());
    },
    release: async () => {},
  };
}

/** Agents wait while a phone is in control, and look again afterwards. */
export function createTurns(): Turns & { hold(on: boolean): void; held(): boolean } {
  let count = 0;
  let held: { promise: Promise<void>; resolve(): void } | undefined;
  return {
    free: () => held?.promise ?? Promise.resolve(),
    taken: () => count,
    held: () => !!held,
    hold(on) {
      if (on === !!held) return;
      if (on) {
        count++;
        let resolve = () => {};
        const promise = new Promise<void>((done) => (resolve = done));
        held = { promise, resolve };
      } else {
        held?.resolve();
        held = undefined;
      }
    },
  };
}

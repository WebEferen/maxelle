export const awayAfter = 3 * 60_000;

/** Whether somebody is at this computer, as far as this window can tell. */
export class Presence {
  #focused: () => boolean;
  #now: () => number;
  #last: number;
  constructor(focused: () => boolean, now: () => number = Date.now) {
    this.#focused = focused;
    this.#now = now;
    this.#last = now();
  }

  touched(): void {
    this.#last = this.#now();
  }

  away(): boolean {
    return !this.#focused() || this.#now() - this.#last >= awayAfter;
  }
}

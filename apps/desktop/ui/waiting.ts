/** The line shown while an agent writes. It changes every few seconds, so a long wait stays alive. */
const phrases = [
  'Finding the answer',
  'Connecting the dots',
  'Reading between the lines',
  'Forging a thought',
  'Turning it over',
  'Weighing the options',
  'Following a thread',
  'Picking the right words',
  'Polishing the edges',
  'Almost there',
  'Still on it',
];
const stepMs = 3200;

/** The opening depends on when the wait began. The last two come only at the end and stay. */
export function waitingPhrase(started: number, now: number): string {
  const step = Math.max(0, Math.floor((now - started) / stepMs));
  const early = phrases.length - 2;
  if (step >= early) return phrases[Math.min(step, phrases.length - 1)];
  return phrases[(Math.floor(started / 1000) + step) % early];
}

/** Each letter is lit a moment after the one before. Words never break in the middle. */
export function shimmer(text: string): string {
  let index = 0;
  return text
    .split(' ')
    .map(
      (word) =>
        '<span>' +
        Array.from(word, (letter) => `<i style="--i:${index++}">${letter}</i>`).join('') +
        '</span>',
    )
    .join(' ');
}

/** Changes the words in place, because a redraw would restart every animation on the page. */
export class WaitingLine {
  #started = new Map<string, number>();
  #timer: ReturnType<typeof setInterval> | undefined;
  #shown = '';

  /** Called after every draw with the conversations that wait for a reply. */
  rendered(root: ParentNode, busy: ReadonlyMap<string, string>): void {
    for (const id of this.#started.keys()) if (!busy.has(id)) this.#started.delete(id);
    for (const id of busy.keys()) if (!this.#started.has(id)) this.#started.set(id, Date.now());
    clearInterval(this.#timer);
    if (!this.#update(root)) return;
    this.#timer = setInterval(() => {
      if (!this.#update(root)) clearInterval(this.#timer);
    }, 400);
  }

  #update(root: ParentNode): boolean {
    const line = root.querySelector<HTMLElement>('[data-waiting]');
    const started = this.#started.get(line?.dataset.waiting ?? '');
    if (!line || started === undefined) return false;
    const phrase = waitingPhrase(started, Date.now());
    if (line.dataset.phrase !== phrase) {
      line.dataset.phrase = phrase;
      line.innerHTML = shimmer(phrase);
      // After a redraw the same words are already there and must not enter again.
      line.toggleAttribute('data-still', phrase === this.#shown);
      this.#shown = phrase;
    }
    return true;
  }
}

type Scroller = Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>;
const near = 8;

/** Keeps a conversation at its end only while the person is there. Any scroll up lets go. */
export class ThreadFollow {
  #last = 0;
  #on = true;

  get following(): boolean {
    return this.#on;
  }

  /** Reads where the person is. Called on scroll and before anything moves the thread. */
  read(thread: Scroller): void {
    const { scrollTop, scrollHeight, clientHeight } = thread;
    if (scrollHeight - scrollTop - clientHeight < near) this.#on = true;
    else if (scrollTop < this.#last - 1) this.#on = false;
    this.#last = scrollTop;
  }

  toEnd(thread: Scroller): void {
    this.#on = true;
    thread.scrollTop = thread.scrollHeight;
    this.#last = thread.scrollTop;
  }

  /** After the content changed: stays at the end, or exactly where the person was reading. */
  settle(thread: Scroller, top = thread.scrollTop): void {
    if (this.#on) return this.toEnd(thread);
    thread.scrollTop = top;
    this.#last = thread.scrollTop;
  }
}

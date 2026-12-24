import { filesInProgress, type Agent } from '@maxelle/core';
import type { Draft } from '@maxelle/desktop-platform';
import type { ThreadFollow } from './thread-follow.js';
import { renderMarkdown } from './markdown.js';
import { ghostCards } from './views/file-card.js';

const pollMs = 120;
const frameMs = 32;
const marks = ['```maxelle-', '~~~~maxelle-'];

/** Blocks for the app come at the end of a reply. Not even their first characters may show. */
export function visibleDraft(written: string): string {
  // Ids of messages named as sources become links only when the reply is whole.
  const text = written.replace(/[ \t]*\[c\d+#\d+(?:[,; ]+c\d+#\d+)*\]|[ \t]*\[c\d*#?\d*$/g, '');
  const found = marks.map((mark) => text.indexOf(mark)).filter((at) => at >= 0);
  if (found.length) return text.slice(0, Math.min(...found)).trimEnd();
  for (const mark of marks)
    for (let size = Math.min(mark.length, text.length); size > 0; size--)
      if (text.endsWith(mark.slice(0, size))) return text.slice(0, -size).trimEnd();
  return text;
}

const plain = (text: string) => text.replace(/[*_`#]+/g, '');
/** The end of the reasoning, from the start of a sentence where there is one. */
export function lastThought(text: string): string {
  const whole = plain(text).trim();
  if (whole.length <= 280) return whole;
  const end = whole.slice(-280);
  const start = /[.!?\n]\s+/.exec(end);
  return start && start.index < 200 ? end.slice(start.index + start[0].length) : '…' + end;
}

/** How much more to show in one frame: steady for a trickle, faster when far behind. */
export const nextLength = (shown: number, ready: number): number =>
  Math.min(ready, shown + Math.max(2, Math.ceil((ready - shown) / 12)));

interface Growing {
  ready: string;
  shown: number;
  thought: string;
  /** Cards of the files it is writing. */
  files: string;
  /** What the page shows of it now. */
  told: string;
}

/** Shows a reply while it is being written. The finished message replaces it. */
export class GrowingReply {
  #replies = new Map<string, Growing>();
  #root: ParentNode | undefined;
  #names: string[] = [];
  readonly #follow: ThreadFollow;
  readonly #read: (draft: string) => Promise<Draft>;

  readonly #drafted: (roomId: string, text: string) => void;

  constructor(
    read: (draft: string) => Promise<Draft>,
    follow: ThreadFollow,
    drafted: (roomId: string, text: string) => void = () => {},
  ) {
    this.#read = read;
    this.#drafted = drafted;
    this.#follow = follow;
  }

  /** What can be shown now, for places outside the conversation. */
  textOf(roomId: string): string {
    return this.#replies.get(roomId)?.ready ?? '';
  }

  async follow<T>(
    roomId: string,
    draft: string,
    write: (draft: string) => Promise<T>,
    read = this.#read,
  ): Promise<T> {
    const reply: Growing = { ready: '', shown: 0, thought: '', files: '', told: '' };
    this.#replies.set(roomId, reply);
    let reading = false;
    const poll = setInterval(() => {
      if (reading) return;
      reading = true;
      // Only a preview: the whole reply still arrives when this fails.
      read(draft)
        .then(({ text, thought }) => {
          if (text) {
            reply.ready = visibleDraft(text);
            reply.files = ghostCards(filesInProgress(text));
            this.#drafted(roomId, text);
          }
          if (thought) reply.thought = thought;
        })
        .catch(() => {})
        .finally(() => (reading = false));
    }, pollMs);
    const paint = setInterval(() => {
      if (reply.shown >= reply.ready.length && reply.told === reply.thought + reply.files) return;
      reply.shown = nextLength(reply.shown, reply.ready.length);
      this.#paint(roomId);
    }, frameMs);
    try {
      return await write(draft);
    } finally {
      clearInterval(poll);
      clearInterval(paint);
      this.#replies.delete(roomId);
    }
  }

  rendered(root: ParentNode, agents: readonly Agent[]): void {
    this.#root = root;
    this.#names = agents.map((agent) => agent.name);
    for (const roomId of this.#replies.keys()) this.#paint(roomId);
  }

  /** Changes only the words of a card that is there, so its shimmer never restarts. */
  #cards(place: HTMLElement, html: string): void {
    const box = place.querySelector('.live-files');
    if (!box) return;
    const next = document.createElement('template');
    next.innerHTML = html;
    const cards = box.querySelectorAll('.file-copy');
    const fresh = next.content.querySelectorAll('.file-copy');
    if (cards.length !== fresh.length) box.replaceChildren(next.content);
    else cards.forEach((card, index) => (card.innerHTML = fresh[index].innerHTML));
    // The page grows with the words, and its newest lines stay in view.
    const pages = next.content.querySelectorAll('.paper');
    box.querySelectorAll('.paper').forEach((page, index) => {
      if (pages[index] && page.innerHTML !== pages[index].innerHTML)
        page.innerHTML = pages[index].innerHTML;
      page.scrollTop = page.scrollHeight;
    });
  }

  #paint(roomId: string): void {
    const place = this.#root?.querySelector<HTMLElement>('[data-live]');
    const reply = this.#replies.get(roomId);
    const body = place?.querySelector('.msg-body');
    const mind = place?.querySelector('.live-thought');
    if (!place || !body || !mind || !reply || place.dataset.live !== roomId) return;
    if (!reply.shown && !reply.thought && !reply.files) return;
    const thread = place.closest('.chat-thread');
    if (thread) this.#follow.read(thread);
    place.hidden = false;
    reply.told = reply.thought + reply.files;
    this.#cards(place, reply.files);
    // The words of the reply take over once they come.
    mind.textContent = reply.shown || reply.files ? '' : lastThought(reply.thought);
    body.innerHTML = renderMarkdown(reply.ready.slice(0, reply.shown), 'live', this.#names);
    if (thread) this.#follow.settle(thread);
  }
}

import type { Agent } from '@maxelle/core';
import type { ThreadFollow } from './thread-follow.js';
import { renderMarkdown } from './markdown.js';

const pollMs = 120;
const frameMs = 32;
const marks = ['```maxelle-', '~~~~maxelle-'];

/** Blocks for the app come at the end of a reply. Not even their first characters may show. */
export function visibleDraft(text: string): string {
  const found = marks.map((mark) => text.indexOf(mark)).filter((at) => at >= 0);
  if (found.length) return text.slice(0, Math.min(...found)).trimEnd();
  for (const mark of marks)
    for (let size = Math.min(mark.length, text.length); size > 0; size--)
      if (text.endsWith(mark.slice(0, size))) return text.slice(0, -size).trimEnd();
  return text;
}

/** How much more to show in one frame: steady for a trickle, faster when far behind. */
export const nextLength = (shown: number, ready: number): number =>
  Math.min(ready, shown + Math.max(2, Math.ceil((ready - shown) / 12)));

interface Growing {
  ready: string;
  shown: number;
}

/** Shows a reply while it is being written. The finished message replaces it. */
export class GrowingReply {
  #replies = new Map<string, Growing>();
  #root: ParentNode | undefined;
  #names: string[] = [];
  readonly #follow: ThreadFollow;
  readonly #read: (draft: string) => Promise<string>;

  constructor(read: (draft: string) => Promise<string>, follow: ThreadFollow) {
    this.#read = read;
    this.#follow = follow;
  }

  /** What can be shown now, for places outside the conversation. */
  textOf(roomId: string): string {
    return this.#replies.get(roomId)?.ready ?? '';
  }

  async follow<T>(roomId: string, draft: string, write: (draft: string) => Promise<T>): Promise<T> {
    const reply: Growing = { ready: '', shown: 0 };
    this.#replies.set(roomId, reply);
    let reading = false;
    const poll = setInterval(() => {
      if (reading) return;
      reading = true;
      // Only a preview: the whole reply still arrives when this fails.
      this.#read(draft)
        .then((text) => {
          if (text) reply.ready = visibleDraft(text);
        })
        .catch(() => {})
        .finally(() => (reading = false));
    }, pollMs);
    const paint = setInterval(() => {
      if (reply.shown >= reply.ready.length) return;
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

  #paint(roomId: string): void {
    const place = this.#root?.querySelector<HTMLElement>('[data-live]');
    const reply = this.#replies.get(roomId);
    const body = place?.querySelector('.msg-body');
    if (!place || !body || !reply?.shown || place.dataset.live !== roomId) return;
    const thread = place.closest('.chat-thread');
    if (thread) this.#follow.read(thread);
    place.hidden = false;
    body.innerHTML = renderMarkdown(reply.ready.slice(0, reply.shown), 'live', this.#names);
    if (thread) this.#follow.settle(thread);
  }
}

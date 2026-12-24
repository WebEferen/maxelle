import type { ChatMention, MessageFile } from '@maxelle/core';
import { button, escapeText as e, icon } from '@maxelle/design-system';

export interface Queued {
  id: string;
  text: string;
  agentId: string;
  files: MessageFile[];
  mentions: ChatMention[];
}

/** Messages written while a reply was still coming. They wait in this window only. */
export class MessageQueue {
  #rooms = new Map<string, Queued[]>();
  /** The message open for editing, which is not sent from under the person. */
  editing = '';

  of(roomId: string): readonly Queued[] {
    return this.#rooms.get(roomId) ?? [];
  }
  add(roomId: string, message: Queued): void {
    this.#rooms.set(roomId, [...this.of(roomId), message]);
  }
  find(roomId: string, id: string): Queued | undefined {
    return this.of(roomId).find((message) => message.id === id);
  }
  remove(roomId: string, id: string): void {
    const left = this.of(roomId).filter((message) => message.id !== id);
    if (left.length) this.#rooms.set(roomId, left);
    else this.#rooms.delete(roomId);
  }
  first(roomId: string, id: string): void {
    const message = this.find(roomId, id);
    if (!message) return;
    this.remove(roomId, id);
    this.#rooms.set(roomId, [message, ...this.of(roomId)]);
  }
  take(roomId: string): Queued | undefined {
    const next = this.of(roomId)[0];
    if (!next || next.id === this.editing) return;
    this.remove(roomId, next.id);
    return next;
  }
  rooms(): string[] {
    return [...this.#rooms.keys()];
  }
}

const line = (action: string, label: string, { id, text }: Queued) =>
  button({
    label,
    variant: 'ghost',
    attrs: { 'data-action': action, 'data-id': id, 'aria-label': `${label}: ${text.slice(0, 40)}` },
  });

export function queuedMessages(waiting: readonly Queued[], busy: boolean): string {
  if (!waiting.length) return '';
  return (
    '<ol class="queued" aria-label="Waiting messages">' +
    waiting
      .map(
        (message) =>
          `<li data-key="${e('queued:' + message.id)}">${icon('clock')}<span>${e(message.text || message.files.map((file) => file.name).join(', '))}</span>` +
          line('queued-now', busy ? 'Now' : 'Send', message) +
          line('queued-edit', 'Edit', message) +
          line('queued-remove', 'Remove', message) +
          '</li>',
      )
      .join('') +
    '</ol>'
  );
}

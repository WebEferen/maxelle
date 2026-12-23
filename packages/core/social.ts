import type { ChangeOffer, XOffer } from './act-offer.js';
import type { Room } from './types.js';

export const xWrites = ['create_post', 'create_thread', 'reply_to_post', 'delete_post'] as const;

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry) => typeof entry === 'string') : [];

/** Pictures are named by the agent and found among the files of the conversation, newest first. */
function picturesOf(room: Room | undefined, names: readonly string[]) {
  const files = (room?.messages ?? []).flatMap((message) => message.files ?? []).reverse();
  const pictures: XOffer['pictures'] = [];
  const missing: string[] = [];
  for (const name of names) {
    const found = files.find((file) => file.name.toLowerCase() === name.trim().toLowerCase());
    if (found) pictures.push({ id: found.id, name: found.name });
    else missing.push(name);
  }
  return { pictures, missing };
}

/** What a tool of X was asked to do, as the card that a person approves. */
export function xOfferOf(
  change: Pick<ChangeOffer, 'tool' | 'args'>,
  account: string,
  room: Room | undefined,
  removed = '',
): XOffer | undefined {
  const { tool, args } = change;
  if (!xWrites.some((name) => name === tool)) return undefined;
  const action = tool === 'reply_to_post' ? 'reply' : tool === 'delete_post' ? 'delete' : 'post';
  const parts =
    action === 'delete'
      ? [removed]
      : tool === 'create_thread'
        ? strings(args.posts)
        : typeof args.text === 'string'
          ? [args.text]
          : [];
  if (!parts.length) return undefined;
  const target = action === 'post' ? '' : String(args.post_id ?? '');
  return {
    kind: 'x',
    action,
    account,
    parts,
    target,
    ...picturesOf(room, action === 'post' ? strings(args.pictures) : []),
  };
}

/**
 * True when nothing in the conversation came from a page, a mail, a post, a file or another chat.
 * Only then may an automation publish without a click.
 */
export function ownWords(room: Room): boolean {
  return room.messages.every(
    (message) =>
      !message.steps?.length &&
      !message.sources?.length &&
      !message.read &&
      !message.control &&
      !message.recall &&
      !message.from &&
      !message.outside &&
      !message.ask &&
      !message.mentions?.length &&
      !message.files?.length,
  );
}

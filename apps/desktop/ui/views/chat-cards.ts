import {
  chatChoices,
  meetingOfRoom,
  modelFor,
  projectTarget,
  type ChatMention,
  type Message,
  type Workspace,
} from '@maxelle/core';
import { button as controlButton, icon } from '@maxelle/design-system';
import { otherAssistant } from '@maxelle/providers/catalog';
import { action as btn, escapeText as e } from '../view-helpers.js';

export type ChatTitles = ReadonlyMap<string, string>;
/** The titles chips show now, by the id of what "#" named. */
export const chatTitles = (state: Workspace): ChatTitles =>
  new Map(chatChoices(state).map((entry) => [entry.id, entry.title]));

const chip = (kind: ChatMention['kind'], id: string, title: string) =>
  `<button type="button" class="mention chat-mention" data-action="hash-open" data-id="${e(kind + ':' + id)}">${e(title)}</button>`;

/** What stands in for each "#Title" of a sent message. A deleted chat stays plain text. */
export const mentionChips = (
  { mentions = [] }: Message,
  titles: ChatTitles,
  inProject: (roomId: string) => boolean = () => false,
) =>
  mentions.flatMap(({ kind, id, title }) => {
    // Issues and pull requests are not in the workspace, so they keep the name they had.
    const item = kind === 'issue' || kind === 'pull';
    const now = item && titles.has(projectTarget(id).project) ? title : titles.get(id);
    if (now === undefined) return [];
    const mark = item || kind === 'project' || inProject(id) ? '&' : '#';
    return [{ title, html: chip(kind, id, mark + now) }];
  });

export function fromLine({ from }: Message, titles: ChatTitles): string {
  if (!from) return '';
  const now = titles.get(from.roomId);
  return `<p class="msg-from">From ${now === undefined ? e('#' + from.title) : chip('chat', from.roomId, '#' + now)}</p>`;
}

const moment = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/** Which other chats the reply was given, and the messages it names as its sources. */
export function readChips({ read }: Message, titles: ChatTitles): string {
  if (!read) return '';
  const chips = read.chats
    .map(({ roomId, title, messageId }) => {
      const now = titles.get(roomId);
      return controlButton({
        className: 'msg-source',
        icon: icon('chats'),
        label: now ?? title + ' (deleted)',
        disabled: now === undefined,
        attrs: {
          'data-action': 'hash-open',
          'data-id': 'chat:' + roomId + (messageId ? ':' + messageId : ''),
        },
      });
    })
    .join('');
  const cited = (read.cited ?? [])
    .map(({ roomId, messageId, title, at }) => {
      const now = titles.get(roomId);
      const day = moment.format(new Date(at));
      return controlButton({
        className: 'msg-source msg-cited',
        label: `${now ?? title}, ${day}`,
        disabled: now === undefined,
        attrs: {
          'data-action': 'hash-open',
          'data-id': `chat:${roomId}:${messageId}`,
          title: 'Open the message this rests on',
        },
      });
    })
    .join('');
  return chips + (read.cut ? '<small class="msg-cut">Only parts were read</small>' : '') + cited;
}

/** Who can answer in the other chat: a member other than the one that wrote. */
export const replierFor = (state: Workspace, roomId: string, writer: string) =>
  state.rooms
    .find((room) => room.id === roomId)
    ?.agentIds.find((id) => id !== writer && !otherAssistant(modelFor(state, id).provider));

/** A message for another chat. Nothing is written there without this click. */
export function postCard(state: Workspace, message: Message, titles: ChatTitles): string {
  const { post, agentId, id } = message;
  if (!post) return '';
  const room = state.rooms.find((entry) => entry.id === post.roomId);
  const title = titles.get(post.roomId) ?? post.title;
  if (post.state === 'declined') return '<p class="recall-done">Not sent.</p>';
  if (post.state === 'sent')
    return `<p class="recall-done">Sent to ${room ? chip('chat', room.id, '#' + title) : e('#' + title)}</p>`;
  const agent = state.agents.find((entry) => entry.id === agentId)?.name ?? 'This agent';
  const open = room && !meetingOfRoom(state, room.id);
  const note = !open
    ? 'That chat cannot take messages any more.'
    : room.agentIds.includes(agentId)
      ? ''
      : `${agent} is not in that chat yet. Sending also adds ${agent}.`;
  return `<section class="plan-card post-card" data-state="proposed" aria-label="${e('Message for ' + title)}">
    <p class="recall-ask"><strong>${e(agent)} wants to write in ${e(title)}</strong>${note ? `<small>${e(note)}</small>` : ''}</p>
    <p class="post-text">${e(post.text)}</p>
    <div class="plan-foot">${btn('hash-skip', 'Not now', { id })}${
      open && replierFor(state, room.id, agentId)
        ? btn('hash-ask', 'Send and ask for a reply', { id })
        : ''
    }${open ? btn('hash-send', 'Send there', { id, className: 'primary' }) : ''}</div></section>`;
}

/** Asked once before text that stayed on this computer goes to a model elsewhere. */
export function shareCard(titles: readonly string[], messageId: string): string {
  return `<section class="plan-card share-card" data-state="proposed" aria-label="Permission to share with your model provider">
    <p class="recall-ask"><strong>Send ${e(titles.join(', '))} to your model provider?</strong>
    <small>This provider has not had it yet. The reply would include its newest text.</small></p>
    <div class="plan-foot">${btn('hash-keep', 'Answer without', { id: messageId })}${btn('hash-share', 'Send', { id: messageId, className: 'primary' })}</div></section>`;
}

import { markDock } from './navigation.js';
import type { Notice } from './notices.js';
import * as core from '@maxelle/core';
import type { Message, Room, Workspace } from '@maxelle/core';
import type { NotificationContent } from '../bridge/platform.js';
import type { Page, UIState } from './types.js';
import {
  deleteGroupDialog,
  deleteRoomDialog,
  groupDialog,
  moveDialog,
  renameDialog,
} from './views/rooms.js';

export interface ThreadContext {
  ui: UIState;
  getState(): Workspace;
  commit(reduce: (state: Workspace) => Workspace): Promise<void>;
  modal(title: string, body: string): void;
  /** What deleting these chats would drop from their folders, in words. */
  folderDrops?(roomIds: readonly string[]): Promise<string>;
  /** The copies of folders of chats that were deleted. */
  forgetFolders?(roomIds: readonly string[]): Promise<void>;
  close(): void;
  notice(message: string): void;
  replied(reply: Notice): void;
  /** The person wants to hear about things that happen out of sight. */
  informs(): boolean;
  notify(content: NotificationContent): Promise<unknown>;
  /** The number on the app's icon. */
  badge(count: number): Promise<unknown>;
  render(): void;
  go(page: Page): void;
  openRoom(id: string): void;
}

export const collapsedGroups = new Set<string>();
const orderKey = 'maxelle.chats-by-group';
export const chatsByGroup = () => localStorage.getItem(orderKey) === 'true';
const setChatsByGroup = (on: boolean) => localStorage.setItem(orderKey, String(on));

const roomById = (state: Workspace, id: string) => state.rooms.find((room) => room.id === id);
const roomsIn = (ctx: ThreadContext, groupId: string) =>
  ctx.getState().rooms.flatMap((room) => (room.groupId === groupId ? [room.id] : []));
const inView = (ctx: ThreadContext, roomId: string) =>
  ctx.ui.page === 'room' && ctx.ui.roomId === roomId && document.hasFocus();

let badged = 0;
function syncBadge(ctx: ThreadContext) {
  const waiting = ctx.informs()
    ? ctx.getState().rooms.filter((room) => !room.muted && core.unreadCount(room) > 0).length
    : 0;
  if (waiting === badged) return;
  badged = waiting;
  ctx.badge(waiting).catch((error: unknown) => console.warn('Badge:', error));
}

function syncUnreadDot(state: Workspace) {
  const unread = state.rooms.filter((room) => !room.muted && core.unreadCount(room) > 0);
  const papers = unread.filter((room) => core.ofDocument(state, room.id)).length;
  const code = unread.filter((room) => core.projectOfRoom(state, room.id)).length;
  const talks = unread.length - papers - code;
  markDock('chats', !!talks, talks ? 'Conversations, unread replies' : 'Conversations');
  markDock('code', !!code, code ? 'Code, unread replies' : 'Code');
  markDock('documents', !!papers, papers ? 'Documents, unread replies' : 'Documents');
}

function markVisibleRoomRead(ctx: ThreadContext) {
  const room = roomById(ctx.getState(), ctx.ui.roomId);
  if (!room || !inView(ctx, room.id) || !core.unreadCount(room)) return;
  ctx
    .commit((state) => (roomById(state, room.id) ? core.markRoomRead(state, room.id) : state))
    .catch((error: unknown) => console.warn('Read state:', error));
}

export function threadsRendered(ctx: ThreadContext) {
  syncUnreadDot(ctx.getState());
  syncBadge(ctx);
  markVisibleRoomRead(ctx);
}

function newReplies(before: Workspace, after: Workspace): { room: Room; message: Message }[] {
  return after.rooms.flatMap((room) => {
    const previous = roomById(before, room.id);
    if (previous?.messages === room.messages) return [];
    const known = new Set(previous?.messages.map((message) => message.id));
    return room.messages
      .filter(
        // What the person sent here from another chat is not news to them.
        (message) => message.role === 'assistant' && !message.from && !known.has(message.id),
      )
      .map((message) => ({ room, message }));
  });
}

function announce(ctx: ThreadContext, room: Room, message: Message) {
  const state = ctx.getState();
  const agent = state.agents.find((item) => item.id === message.agentId)?.name ?? 'Agent';
  const title = room.title.slice(0, 120);
  ctx.replied({
    kind: 'reply',
    text: core.oneLine(message.text).slice(0, 160) || 'Replied',
    openId: room.id,
    from: { agentId: message.agentId, name: agent, title },
  });
  if (!ctx.informs()) return;
  ctx
    .notify({ reminderId: `room:${room.id}:${message.id}`, title: agent, body: title })
    .catch((error: unknown) => console.warn('Notification:', error));
}

/** Runs after every saved change, so replies from any source are reported the same way. */
export function threadsCommitted(ctx: ThreadContext, before: Workspace, after: Workspace) {
  const unseen = newReplies(before, after).filter(({ room }) => !inView(ctx, room.id));
  for (const { room, message } of unseen) if (!room.muted) announce(ctx, room, message);
  if (unseen.length && (ctx.ui.page === 'chats' || ctx.ui.page === 'documents')) ctx.render();
  syncUnreadDot(after);
  syncBadge(ctx);
  markVisibleRoomRead(ctx);
}

export function openFromNotification(ctx: ThreadContext, reminderId: string) {
  const [kind, roomId] = reminderId.split(':');
  if (kind === 'room' && roomId && roomById(ctx.getState(), roomId)) ctx.openRoom(roomId);
}

export async function installThreads(
  ctx: ThreadContext,
  listen: (handler: (reminderId: string) => void) => Promise<void>,
) {
  window.addEventListener('focus', () => markVisibleRoomRead(ctx));
  try {
    await listen((id) => openFromNotification(ctx, id));
  } catch (error) {
    console.warn('Notification clicks:', error);
  }
}

const focusElement = (id: string) => document.getElementById(id)?.focus();

function requireRoom(ctx: ThreadContext, id: string) {
  const room = roomById(ctx.getState(), id);
  if (!room) throw new Error('Conversation not found.');
  return room;
}

function requireGroup(ctx: ThreadContext, id: string) {
  const group = ctx.getState().roomGroups?.find((item) => item.id === id);
  if (!group) throw new Error('Group not found.');
  return group;
}

/** Leaves a conversation that no longer exists and drops what was typed there. */
function forgetRemovedRooms(ctx: ThreadContext) {
  const state = ctx.getState();
  for (const map of [ctx.ui.drafts, ctx.ui.errors])
    for (const id of map.keys()) if (!roomById(state, id)) map.delete(id);
  ctx.close();
  if (ctx.ui.page === 'room' && !roomById(state, ctx.ui.roomId)) ctx.go('chats');
  else ctx.render();
}

export async function threadAction(action: string, id: string, ctx: ThreadContext) {
  switch (action) {
    case 'thread-open':
      ctx.openRoom(id);
      break;
    case 'thread-new-group':
      ctx.modal('New group', groupDialog());
      break;
    case 'thread-rename-group':
      ctx.modal('Rename group', groupDialog(requireGroup(ctx, id)));
      break;
    case 'thread-delete-group':
      ctx.modal(
        'Delete group',
        deleteGroupDialog(
          ctx.getState(),
          requireGroup(ctx, id),
          await ctx.folderDrops?.(roomsIn(ctx, id)),
        ),
      );
      break;
    case 'thread-order':
      setChatsByGroup(!chatsByGroup());
      ctx.render();
      focusElement('conversations-menu');
      break;
    case 'thread-toggle-group':
      if (!collapsedGroups.delete(id)) collapsedGroups.add(id);
      ctx.render();
      document
        .querySelector<HTMLElement>(
          `[data-action="thread-toggle-group"][data-id="${CSS.escape(id)}"]`,
        )
        ?.focus();
      break;
    case 'thread-rename':
      ctx.modal('Rename conversation', renameDialog(requireRoom(ctx, id)));
      break;
    case 'thread-move':
      ctx.modal('Move to group', moveDialog(ctx.getState(), requireRoom(ctx, id)));
      break;
    case 'thread-mute': {
      const muted = !requireRoom(ctx, id).muted;
      await ctx.commit((s) => core.setRoomMuted(s, id, muted));
      ctx.render();
      focusElement('thread-menu-' + id);
      ctx.notice(muted ? 'Conversation muted.' : 'Conversation unmuted.');
      break;
    }
    case 'thread-pin': {
      const pinned = !requireRoom(ctx, id).pinned;
      await ctx.commit((s) => core.setRoomPinned(s, id, pinned));
      ctx.render();
      focusElement('thread-menu-' + id);
      ctx.notice(pinned ? 'Conversation pinned to the top.' : 'Conversation unpinned.');
      break;
    }
    case 'thread-delete':
      ctx.modal(
        'Delete this conversation?',
        deleteRoomDialog(requireRoom(ctx, id), await ctx.folderDrops?.([id])),
      );
      break;
    case 'thread-confirm-delete':
      await ctx.commit((s) => core.deleteRoom(s, id));
      await ctx.forgetFolders?.([id]);
      forgetRemovedRooms(ctx);
      break;
  }
}

export async function threadSubmit(form: HTMLFormElement, ctx: ThreadContext) {
  const data = new FormData(form);
  const get = (key: string) => String(data.get(key) ?? '').trim();
  const id = form.dataset.id ?? '';
  switch (form.id) {
    case 'thread-group-form':
      await ctx.commit((s) =>
        id
          ? core.renameRoomGroup(s, id, get('name'))
          : core.createRoomGroup(s, { id: core.newId(), name: get('name') }),
      );
      // It is empty, so it shows only among the groups.
      if (!id) setChatsByGroup(true);
      ctx.close();
      ctx.render();
      if (id) focusElement('thread-group-menu-' + id);
      break;
    case 'thread-rename-form':
      await ctx.commit((s) => core.renameRoom(s, id, get('title')));
      ctx.close();
      ctx.render();
      focusElement('thread-menu-' + id);
      break;
    case 'thread-move-form': {
      const name = get('name');
      const groupId = name ? core.newId() : get('groupId');
      await ctx.commit((s) => {
        const next = name ? core.createRoomGroup(s, { id: groupId, name }) : s;
        return core.moveRoom(next, id, groupId);
      });
      collapsedGroups.delete(groupId);
      ctx.close();
      ctx.render();
      focusElement('thread-menu-' + id);
      break;
    }
    case 'thread-delete-group-form': {
      const dropped = data.has('deleteRooms') ? roomsIn(ctx, id) : [];
      await ctx.commit((s) =>
        core.deleteRoomGroup(s, id, { deleteRooms: data.has('deleteRooms') }),
      );
      await ctx.forgetFolders?.(dropped);
      collapsedGroups.delete(id);
      forgetRemovedRooms(ctx);
      break;
    }
  }
}

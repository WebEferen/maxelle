import type { Room, RoomGroup, Workspace } from './types.js';

function name(value: string, label: string, max: number): string {
  const result = value.trim();
  if (!result) throw new Error(`Enter a value for ${label}.`);
  if (result.length > max) throw new Error(`${label} can contain up to ${max} characters.`);
  return result;
}

function findRoom(state: Workspace, id: string): Room {
  const room = state.rooms.find((item) => item.id === id);
  if (!room) throw new Error('Conversation not found.');
  return room;
}

function findGroup(state: Workspace, id: string): RoomGroup {
  const group = state.roomGroups?.find((item) => item.id === id);
  if (!group) throw new Error('Group not found.');
  return group;
}

function replaceRoom(state: Workspace, id: string, change: (room: Room) => Room): Workspace {
  const next = change(findRoom(state, id));
  return { ...state, rooms: state.rooms.map((room) => (room.id === id ? next : room)) };
}

function ungroup(room: Room): Room {
  const next = { ...room };
  delete next.groupId;
  return next;
}

export function createRoomGroup(
  state: Workspace,
  input: { id: string; name: string; createdAt?: Date },
): Workspace {
  if (!/^[a-zA-Z0-9._-]{1,128}$/.test(input.id)) throw new Error('Invalid identifier.');
  const groups = state.roomGroups ?? [];
  if (groups.some((group) => group.id === input.id))
    throw new Error('This identifier is already in use.');
  const group = {
    id: input.id,
    name: name(input.name, 'Group name', 80),
    createdAt: (input.createdAt ?? new Date()).toISOString(),
  };
  return { ...state, roomGroups: [...groups, group] };
}

export function renameRoomGroup(state: Workspace, id: string, value: string): Workspace {
  findGroup(state, id);
  const next = name(value, 'Group name', 80);
  return {
    ...state,
    roomGroups: state.roomGroups?.map((group) =>
      group.id === id ? { ...group, name: next } : group,
    ),
  };
}

export function moveRoom(state: Workspace, roomId: string, groupId: string): Workspace {
  if (groupId) findGroup(state, groupId);
  return replaceRoom(state, roomId, (room) => (groupId ? { ...room, groupId } : ungroup(room)));
}

export function renameRoom(state: Workspace, id: string, title: string): Workspace {
  return replaceRoom(state, id, (room) => ({
    ...room,
    title: name(title, 'Conversation name', 180),
  }));
}

function removeRooms(state: Workspace, ids: Set<string>): Workspace {
  const { assistant } = state;
  const messages = new Set(
    state.rooms.flatMap((room) => (ids.has(room.id) ? room.messages.map(({ id }) => id) : [])),
  );
  return {
    ...state,
    ...(assistant
      ? {
          assistant: {
            ...assistant,
            activity: assistant.activity.filter((record) => !messages.has(record.id)),
            memory: assistant.memory.filter(
              ({ scope }) => scope.kind !== 'room' || !ids.has(scope.id),
            ),
            briefs: assistant.briefs.map((brief) => ({
              ...brief,
              facts: brief.facts.filter(
                ({ source }) => source.kind !== 'message' || !ids.has(source.roomId),
              ),
            })),
          },
        }
      : {}),
    rooms: state.rooms.filter((room) => !ids.has(room.id)),
    ...(state.projects
      ? {
          projects: state.projects.map((project) => ({
            ...project,
            roomIds: project.roomIds.filter((id) => !ids.has(id)),
          })),
        }
      : {}),
    // Tasks outlive their conversation; the decoder rejects a source that points nowhere.
    tasks: state.tasks.map((task) =>
      task.source && ids.has(task.source.roomId) ? { ...task, source: null } : task,
    ),
  };
}

export function deleteRoom(state: Workspace, id: string): Workspace {
  findRoom(state, id);
  return removeRooms(state, new Set([id]));
}

export function deleteRoomGroup(
  state: Workspace,
  id: string,
  { deleteRooms = false }: { deleteRooms?: boolean } = {},
): Workspace {
  findGroup(state, id);
  const members = new Set(state.rooms.filter((room) => room.groupId === id).map((room) => room.id));
  const base = deleteRooms ? removeRooms(state, members) : state;
  return {
    ...base,
    ...(base.assistant
      ? {
          assistant: {
            ...base.assistant,
            memory: base.assistant.memory.filter(
              ({ scope }) => scope.kind !== 'group' || scope.id !== id,
            ),
          },
        }
      : {}),
    rooms: base.rooms.map((room) => (room.groupId === id ? ungroup(room) : room)),
    roomGroups: base.roomGroups?.filter((group) => group.id !== id),
  };
}

export function setRoomMuted(state: Workspace, id: string, muted: boolean): Workspace {
  return replaceRoom(state, id, (room) => ({ ...room, muted }));
}

export function setRoomPinned(state: Workspace, id: string, pinned: boolean): Workspace {
  return replaceRoom(state, id, (room) => ({ ...room, pinned }));
}

/** A room without a read marker predates unread tracking and counts as read. */
export function unreadCount(room: Room): number {
  const { readAt } = room;
  if (!readAt) return 0;
  return room.messages.filter((item) => item.role === 'assistant' && item.createdAt > readAt)
    .length;
}

export function markRoomRead(state: Workspace, id: string, at: Date = new Date()): Workspace {
  const room = findRoom(state, id);
  if (!unreadCount(room)) return state;
  const readAt = room.messages.reduce(
    (latest, item) => (item.createdAt > latest ? item.createdAt : latest),
    at.toISOString(),
  );
  return replaceRoom(state, id, (current) => ({ ...current, readAt }));
}

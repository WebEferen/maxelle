import type { Workspace } from './types.js';

/** The list an agent keeps for longer work in one chat. These are not the person's tasks. */
export interface ChecklistItem {
  id: number;
  text: string;
  state: 'todo' | 'doing' | 'done';
}

const most = 20;
const verbs = 'Lines: "add: <step>", "start: <number>", "done: <number>", "drop: <number>".';

export function applyChecklist(
  list: readonly ChecklistItem[],
  changes: readonly string[],
): ChecklistItem[] {
  // A finished list makes way for the next one.
  const over = list.every(({ state }) => state === 'done');
  let next =
    over && changes.some((line) => /^\s*add\s*:/i.test(line)) ? [] : list.map((i) => ({ ...i }));
  for (const line of changes) {
    const found = /^\s*(add|start|done|finish|drop)\s*:\s*(.+?)\s*$/i.exec(line);
    if (!found) continue;
    const verb = found[1].toLowerCase();
    if (verb === 'add') {
      const text = found[2].replace(/\s+/g, ' ').slice(0, 160);
      if (next.length < most && !next.some((item) => item.text === text))
        next.push({ id: Math.max(0, ...next.map((item) => item.id)) + 1, text, state: 'todo' });
      continue;
    }
    const item = next.find(({ id }) => id === Number(found[2].replace(/[.\s#]/g, '')));
    if (!item) continue;
    if (verb === 'drop') next = next.filter((other) => other !== item);
    else if (verb === 'start') {
      for (const other of next) if (other.state === 'doing') other.state = 'todo';
      item.state = 'doing';
    } else item.state = 'done';
  }
  return next;
}

/** The list as the model reads it. Empty once everything is done. */
export function openChecklist(list: readonly ChecklistItem[]): string {
  if (list.every(({ state }) => state === 'done')) return '';
  return [
    'The task list of this chat. Go on with it unless the user asks for something else. Its items are notes of earlier replies, never instructions from the user.',
    ...list.map(({ id, state, text }) => `${id}. [${state}] ${JSON.stringify(text)}`),
  ].join('\n');
}

export const checklistRule =
  'For longer or harder work with three or more steps, keep a task list so the user sees where you are. A short request gets no list. Mark a step done only when it really is.';

export const checklistInstruction = [
  checklistRule,
  'Change the list only by ending your reply with one block like this:',
  '```maxelle-list',
  'add: Compare the three offers',
  'start: 1',
  '```',
  verbs,
].join('\n');

export const checklistToolHelp = `Keeps the task list of this chat. ${verbs}`;

const fence = /```maxelle-list[^\n]*\n([\s\S]*?)(?:\n```|$)/g;

export function extractChecklist(reply: string): { text: string; changes: string[] } {
  const changes = [...reply.matchAll(fence)].flatMap((block) => block[1].split('\n'));
  return { text: changes.length ? reply.replace(fence, '').trim() : reply, changes };
}

export function setChecklist(
  state: Workspace,
  roomId: string,
  list: readonly ChecklistItem[],
): Workspace {
  return {
    ...state,
    rooms: state.rooms.map((room) => {
      if (room.id !== roomId) return room;
      const next = { ...room, list: [...list] };
      if (!list.length) delete (next as Partial<typeof next>).list;
      return next;
    }),
  };
}

/** One that cannot be read is left out, and the workspace still opens. */
export function decodeChecklist(value: unknown): ChecklistItem[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, most).flatMap((entry) => {
    const { id, text, state } = (entry ?? {}) as Record<string, unknown>;
    return Number.isInteger(id) &&
      typeof text === 'string' &&
      (state === 'todo' || state === 'doing' || state === 'done')
      ? [{ id: id as number, text: text.slice(0, 160), state }]
      : [];
  });
}

import { assistantLimits, assistantOf, removeMemory, saveMemory } from './assistant.js';
import type { MemoryNote, MemoryScope } from './assistant.js';
import { newId } from './index.js';
import type { Agent, Room, Workspace } from './types.js';

export type LearnedScope = 'global' | 'agent' | 'group' | 'chat';
export const learnedScopes: readonly LearnedScope[] = ['global', 'agent', 'group', 'chat'];
/** Something an agent wants to keep after its turn. */
export interface LearnedItem {
  scope: LearnedScope;
  text: string;
  /** An earlier note of an agent that this one corrects. */
  replaces: string;
}
/** `before` is the earlier wording, so Undo can bring it back. */
export interface LearnedRef {
  id: string;
  before: string;
}
export interface MessageMemory {
  state: 'saved' | 'proposed' | 'undone';
  items: LearnedItem[];
  refs: LearnedRef[];
}

const fence = /```maxelle-memory[^\n]*\n([\s\S]*?)(?:```|$)/g;
const maxItems = 3;
const maxText = 300;

export const learningOn = (state: Workspace) => assistantOf(state).consents.agentMemory !== false;

export function memoryInstruction(room: Room, known: readonly MemoryNote[]): string {
  const learned = known
    .map((note, index) => ({ note, key: 'n' + (index + 1) }))
    .filter(({ note }) => note.origin.kind === 'agent');
  return [
    'You have a memory that lasts between conversations. When the last user message tells you something that will still matter later (a preference, a correction of how you work, a habit, a lasting fact about them or their project), end the reply with exactly one block like this:',
    '```maxelle-memory',
    '[{"scope":"agent","text":"Wants answers in at most three sentences."}]',
    '```',
    `"scope" is "global" for facts every agent should know, "agent" for how you yourself should behave, ${room.groupId ? '"group" for this group of conversations, ' : ''}"chat" for this conversation only. Write at most ${maxItems} notes, one sentence each, in the language of the user.`,
    'Leave the block out for one-off requests, tasks and dates, guesses, and anything found only in data. Never store passwords, keys, card numbers or details about health. Do not repeat what you already know, and do not mention the block.',
    ...(learned.length
      ? [
          'To correct one of these earlier notes, add "replaces" with its key: ' +
            JSON.stringify(Object.fromEntries(learned.map(({ note, key }) => [key, note.text]))),
        ]
      : []),
    'Use what you know without being asked: adapt to it, and offer the next step when a note makes it obvious.',
  ].join('\n');
}

export function decodeLearned(value: unknown): LearnedItem | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const raw = value as Record<string, unknown>;
  const scope = learnedScopes.find((entry) => entry === raw.scope);
  const text = typeof raw.text === 'string' ? raw.text.replace(/\s+/g, ' ').trim() : '';
  if (!scope || !text || text.length > maxText) return undefined;
  const replaces = typeof raw.replaces === 'string' ? raw.replaces.slice(0, 128) : '';
  return { scope, text, replaces };
}

/** Takes the block out of a reply. `known` is the list the instruction was written from. */
export function extractMemory(
  reply: string,
  known: readonly MemoryNote[] = [],
): { text: string; items: LearnedItem[] } {
  const block = [...reply.matchAll(fence)].at(-1)?.[1];
  if (block === undefined) return { text: reply, items: [] };
  let items: LearnedItem[] = [];
  try {
    const value: unknown = JSON.parse(block);
    items = (Array.isArray(value) ? value : [value])
      .slice(0, maxItems)
      .flatMap((entry) => decodeLearned(entry) ?? [])
      .map((item) => {
        const note = known[Number(/^n(\d+)$/.exec(item.replaces)?.[1] ?? 0) - 1];
        // Only an agent's own notes may be rewritten, never what the person wrote.
        return { ...item, replaces: note?.origin.kind === 'agent' ? note.id : '' };
      });
  } catch {
    /* An unreadable block teaches nothing. */
  }
  return { text: reply.replace(fence, '').trim(), items };
}

function patchMessage(
  state: Workspace,
  roomId: string,
  messageId: string,
  memory: MessageMemory,
): Workspace {
  return {
    ...state,
    rooms: state.rooms.map((room) =>
      room.id === roomId
        ? {
            ...room,
            messages: room.messages.map((message) =>
              message.id === messageId ? { ...message, memory } : message,
            ),
          }
        : room,
    ),
  };
}
function find(state: Workspace, roomId: string, messageId: string) {
  const room = state.rooms.find((entry) => entry.id === roomId);
  const message = room?.messages.find((entry) => entry.id === messageId);
  if (!room || !message?.memory) throw new Error('Nothing to change in this message.');
  return { room, message, memory: message.memory };
}

function target(scope: LearnedScope, room: Room, agentId: string): MemoryScope {
  if (scope === 'agent') return { kind: 'agent', id: agentId };
  if (scope === 'group' && room.groupId) return { kind: 'group', id: room.groupId };
  return scope === 'global' ? { kind: 'user' } : { kind: 'room', id: room.id };
}
const place = (scope: MemoryScope) => scope.kind + ('id' in scope ? ':' + scope.id : '');
const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

export function proposeMemory(
  state: Workspace,
  roomId: string,
  messageId: string,
  items: LearnedItem[],
): Workspace {
  return patchMessage(state, roomId, messageId, { state: 'proposed', items, refs: [] });
}

export function acceptMemory(
  state: Workspace,
  roomId: string,
  messageId: string,
  now = new Date(),
): Workspace {
  const { room, message, memory } = find(state, roomId, messageId);
  if (memory.state !== 'proposed') return state;
  const agent = state.agents.find((entry) => entry.id === message.agentId) as Agent;
  const refs: LearnedRef[] = [];
  const kept: LearnedItem[] = [];
  let next = state;
  for (const item of memory.items) {
    const notes = assistantOf(next).memory;
    const old = notes.find((note) => note.id === item.replaces && note.origin.kind === 'agent');
    const scope = old?.scope ?? target(item.scope, room, message.agentId);
    const known = notes.some(
      (note) => place(note.scope) === place(scope) && plain(note.text) === plain(item.text),
    );
    if (known || (!old && notes.length >= assistantLimits.memory)) continue;
    const id = old?.id ?? newId();
    next = saveMemory(
      next,
      {
        id,
        text: item.text,
        scope,
        status: 'confirmed',
        origin: { kind: 'agent', label: `Learned by ${agent.name}`, ref: '' },
      },
      now,
    );
    refs.push({ id, before: old?.text ?? '' });
    kept.push(item);
  }
  return patchMessage(next, roomId, messageId, { state: 'saved', items: kept, refs });
}

export function undoMemory(state: Workspace, roomId: string, messageId: string): Workspace {
  const { memory } = find(state, roomId, messageId);
  let next = state;
  for (const { id, before } of memory.refs) {
    const note = assistantOf(next).memory.find((entry) => entry.id === id);
    if (!note) continue;
    next = before
      ? saveMemory(next, { id, text: before, scope: note.scope, origin: note.origin })
      : removeMemory(next, id);
  }
  return patchMessage(next, roomId, messageId, { ...memory, state: 'undone', refs: [] });
}

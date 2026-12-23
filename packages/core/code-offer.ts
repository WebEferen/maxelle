import type { Workspace } from './types.js';

/** Work on a code project an agent offered. It starts only when the person sets it up. */
export interface MessageCode {
  state: 'offered' | 'started' | 'dismissed';
  task: string;
}

const fence = /```maxelle-code[^\n]*\n([\s\S]*?)(?:```|$)/g;

export const codeInstruction = [
  'This app has a Code tab where an agent works on a project folder of the user: it reads and changes files in a copy, runs the tests and shows every change before anything is kept. You cannot choose the folder or start it. When the last user message asks you to build, fix or change code in a project of theirs, say in one short sentence that you can take it on there and end the reply with exactly one block like this:',
  '```maxelle-code',
  '{"task":"Fix the failing date test in the invoices module"}',
  '```',
  '"task" is the whole job in plain words, without any path. Do not use the block for a question about code or for a snippet you can write right here.',
].join('\n');

export function decodeCodeOffer(value: unknown): Pick<MessageCode, 'task'> | undefined {
  if (typeof value !== 'object' || value === null || !('task' in value)) return undefined;
  const task = typeof value.task === 'string' ? value.task.trim().slice(0, 1000) : '';
  return task ? { task } : undefined;
}

export function extractCode(reply: string): { text: string; code?: Pick<MessageCode, 'task'> } {
  const block = [...reply.matchAll(fence)].at(-1)?.[1];
  if (block === undefined) return { text: reply };
  const text = reply.replace(fence, '').trim();
  try {
    return { text, code: decodeCodeOffer(JSON.parse(block)) };
  } catch {
    return { text };
  }
}

export function setCodeOffer(
  state: Workspace,
  roomId: string,
  messageId: string,
  code: MessageCode,
): Workspace {
  return {
    ...state,
    rooms: state.rooms.map((room) =>
      room.id === roomId
        ? {
            ...room,
            messages: room.messages.map((message) =>
              message.id === messageId ? { ...message, code } : message,
            ),
          }
        : room,
    ),
  };
}

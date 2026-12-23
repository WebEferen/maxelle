import { assistantOf } from './assistant.js';
import type { Workspace } from './types.js';

export type ControlTarget = 'browser' | 'computer' | 'cloud';
/** Kept on the agent's message: the task it wants to carry out, and the answer. */
export interface MessageControl {
  state: 'asked' | 'allowed' | 'declined';
  target: ControlTarget;
  task: string;
}

export const controlNames = {
  browser: 'the browser',
  computer: 'this computer',
  cloud: 'the cloud computer',
} as const;
const fence = /```maxelle-control[^\n]*\n([\s\S]*?)(?:```|$)/g;
const clean = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 1000);

/** What the person switched on. The browser asks every time, so it starts on. */
export function controlTargets(state: Workspace, cloud = false): ControlTarget[] {
  const { consents } = assistantOf(state);
  return [
    ...(consents.browserControl === false ? [] : (['browser'] as const)),
    ...(consents.computerControl ? (['computer'] as const) : []),
    // Only a paid and signed-in account has one, which the caller knows.
    ...(cloud && consents.cloudControl !== false ? (['cloud'] as const) : []),
  ];
}

export const searchInstruction =
  'You can search the web while you write a reply, without opening a browser. Do it for anything current and anything you are not sure about, and give the pages you used as markdown links. When searching did not bring what was needed, say so plainly.';

export function controlInstruction(targets: readonly ControlTarget[], searches = false): string {
  const abilities = {
    browser:
      '"browser" opens websites in your own browser next to the conversation, reads them and fills them in',
    computer:
      '"computer" works in the apps installed on this computer and saves screenshots to a folder',
    cloud:
      '"cloud" opens websites in a browser on the user\'s cloud computer, which stays signed in there; use it when the user asks for the cloud computer',
  };
  return [
    `You can carry out tasks for the user: ${targets.map((target) => abilities[target]).join('; ')}. Only when the last user message asks for something that needs this, say in one short sentence what you are going to do and end the reply with exactly one block like this:`,
    '```maxelle-control',
    `{"target":"${targets[0]}","task":"Find the opening hours of the library in Ana's street"}`,
    '```',
    ...(searches
      ? [
          'You search the web yourself, so use "browser" only when the user asks for the browser, when something has to be done on a website, or when searching did not bring what was needed.',
        ]
      : []),
    'Describe the whole task in "task", with every detail from the conversation it needs. The user starts it with one click. Never say it is done, and never use the block for anything your own knowledge already answers.',
  ].join('\n');
}

export function extractControl(
  reply: string,
  targets: readonly ControlTarget[],
): { text: string; control?: Omit<MessageControl, 'state'> } {
  const block = [...reply.matchAll(fence)].at(-1)?.[1];
  if (block === undefined) return { text: reply };
  const text = reply.replace(fence, '').trim();
  try {
    const value: unknown = JSON.parse(block);
    if (typeof value === 'object' && value !== null && 'target' in value && 'task' in value) {
      const target = targets.find((entry) => entry === value.target);
      const task = typeof value.task === 'string' ? clean(value.task) : '';
      if (target && task) return { text, control: { target, task } };
    }
  } catch {
    /* An unreadable request starts nothing. */
  }
  return { text };
}

/** "Use the browser: ..." is the person asking directly, so nothing has to be confirmed. */
export function directControl(text: string): Omit<MessageControl, 'state'> | undefined {
  const found = /^\s*use (the browser|this computer|the cloud computer)\s*:\s*([\s\S]+)$/i.exec(
    text,
  );
  const task = found?.[2].trim().slice(0, 4000);
  if (!found || !task) return undefined;
  const name = found[1].toLowerCase();
  const target =
    name === 'the browser' ? 'browser' : name === 'this computer' ? 'computer' : 'cloud';
  return { target, task };
}

function patch(state: Workspace, roomId: string, messageId: string, control: MessageControl) {
  return {
    ...state,
    rooms: state.rooms.map((room) =>
      room.id === roomId
        ? {
            ...room,
            messages: room.messages.map((message) =>
              message.id === messageId ? { ...message, control } : message,
            ),
          }
        : room,
    ),
  };
}
export const askControl = (
  state: Workspace,
  roomId: string,
  messageId: string,
  control: Omit<MessageControl, 'state'>,
): Workspace => patch(state, roomId, messageId, { ...control, state: 'asked' });

/** Each task starts at most once. */
export function answerControl(
  state: Workspace,
  roomId: string,
  messageId: string,
  answer: 'allowed' | 'declined',
): Workspace {
  const control = state.rooms
    .find((room) => room.id === roomId)
    ?.messages.find((message) => message.id === messageId)?.control;
  if (control?.state !== 'asked') throw new Error('This task was already answered.');
  return patch(state, roomId, messageId, { ...control, state: answer });
}

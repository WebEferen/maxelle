import type { Workspace } from './types.js';

/** A service an agent was asked to connect. Keys never pass through here or through a model. */
export interface MessageConnect {
  state: 'offered' | 'connected' | 'dismissed';
  service: string;
  /** Where the agent thinks the server is. The person confirms the address. */
  url: string;
}

const fence = /```maxelle-connect[^\n]*\n([\s\S]*?)(?:```|$)/g;

export const connectInstruction = [
  'You can connect services and MCP servers to this app. When the last user message asks to find, add, set up or connect a service, an integration or an MCP server, say in one short sentence that you are setting it up and end the reply with exactly one block like this:',
  '```maxelle-connect',
  '{"service":"Notion","url":""}',
  '```',
  'The app then finds the server, shows its address or the program it would run on this computer, opens the sign-in page or asks for a key in a protected field, and tests the connection. "service" is the plain name of the service. Fill "url" only with the public https address of an MCP server that the user gave you or that you are certain belongs to that service, otherwise leave it empty: the app searches by itself. Never ask the user to write a key, a token or a password in the conversation, and never repeat one: tell them that the protected field in the card is the place for it.',
].join('\n');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function decodeConnect(value: unknown): Pick<MessageConnect, 'service' | 'url'> | undefined {
  if (!isRecord(value) || typeof value.service !== 'string') return undefined;
  const service = value.service.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!service) return undefined;
  const given = typeof value.url === 'string' ? value.url.trim() : '';
  let url = '';
  try {
    const parsed = new URL(given);
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.search)
      url = parsed.href.slice(0, 1024);
  } catch {
    /* Without an address the app looks for one. */
  }
  return { service, url };
}

export function extractConnect(reply: string): {
  text: string;
  connect?: Pick<MessageConnect, 'service' | 'url'>;
} {
  const block = [...reply.matchAll(fence)].at(-1)?.[1];
  if (block === undefined) return { text: reply };
  const text = reply.replace(fence, '').trim();
  try {
    return { text, connect: decodeConnect(JSON.parse(block)) };
  } catch {
    return { text };
  }
}

export function setConnect(
  state: Workspace,
  roomId: string,
  messageId: string,
  change: Partial<MessageConnect>,
): Workspace {
  return {
    ...state,
    rooms: state.rooms.map((room) =>
      room.id === roomId
        ? {
            ...room,
            messages: room.messages.map((message) =>
              message.id === messageId
                ? {
                    ...message,
                    connect: {
                      state: 'offered',
                      service: '',
                      url: '',
                      ...message.connect,
                      ...change,
                    },
                  }
                : message,
            ),
          }
        : room,
    ),
  };
}

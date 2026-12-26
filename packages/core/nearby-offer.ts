/** What an agent asked the phone to look for. The person's position is never part of it. */
export interface MessageNearby {
  query: string;
}

const fence = /```maxelle-nearby[^\n]*\n([\s\S]*?)(?:```|$)/g;

export const nearbyInstruction = [
  'The phone of the user can look for places around them. When the last user message asks for places near them, such as cafes, shops or a pharmacy nearby, write one short sentence such as "Here is what is around you." and end the reply with exactly one block like this:',
  '```maxelle-nearby',
  '{"query":"cafe with outdoor seating"}',
  '```',
  'The phone searches and shows the list. Do not ask where the user is, do not say that you cannot see their location, do not search the web or use a browser for it, and never invent places. "query" says in a few words what to look for.',
].join('\n');

export function decodeNearby(value: unknown): MessageNearby | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { query } = value as Record<string, unknown>;
  if (typeof query !== 'string') return undefined;
  const line = query.replace(/\s+/g, ' ').trim().slice(0, 80).trim();
  return line ? { query: line } : undefined;
}

export function extractNearby(reply: string): { text: string; nearby?: MessageNearby } {
  const block = [...reply.matchAll(fence)].at(-1)?.[1];
  if (block === undefined) return { text: reply };
  const text = reply.replace(fence, '').trim();
  try {
    const nearby = decodeNearby(JSON.parse(block));
    return nearby ? { text, nearby } : { text };
  } catch {
    return { text };
  }
}

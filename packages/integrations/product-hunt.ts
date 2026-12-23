import { isObject, type JsonObject } from './contracts.js';
import { ApiError } from './errors.js';
import type { McpConnection } from './mcp.js';
import type { Net } from './web-api.js';

export async function productHunt(
  net: Net,
  token: string,
  query: string,
  variables: JsonObject = {},
): Promise<JsonObject> {
  const response = await net('https://api.producthunt.com/v2/api/graphql', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  if (response.status === 401 || response.status === 403)
    throw new ApiError(502, 'Product Hunt did not accept the token.');
  if (response.status === 429)
    throw new ApiError(429, 'Product Hunt says there were too many requests. Try later.');
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok || !isObject(body) || !isObject(body.data) || body.errors)
    throw new ApiError(502, 'Product Hunt could not answer this.');
  return body.data;
}

/** A day on Product Hunt starts at midnight in California. */
export function launchDay(day: string, now = new Date()): { after: string; before: string } {
  const zone = 'America/Los_Angeles';
  const date = /^\d{4}-\d\d-\d\d$/.test(day)
    ? day
    : new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(now);
  const midnight = (at: string) => {
    const noon = new Date(`${at}T12:00:00Z`);
    const offset = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' })
      .formatToParts(noon)
      .find((part) => part.type === 'timeZoneName')!.value;
    return new Date(`${at}T00:00:00${offset.replace('GMT', '')}`);
  };
  const start = midnight(date);
  const next = new Date(start.getTime() + 36 * 3_600_000).toISOString().slice(0, 10);
  return { after: start.toISOString(), before: midnight(next).toISOString() };
}

const summary = 'name slug tagline url votesCount commentsCount createdAt featuredAt';
const tool = (name: string, description: string, properties: JsonObject, required: string[]) => ({
  name,
  description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
  annotations: { readOnlyHint: true },
});
const text = { type: 'string' } as const;
const day = { type: 'string', description: 'YYYY-MM-DD. Without it, today in California.' };
const tools = [
  tool('posts_of_day', 'Launches of one day, most votes first.', { date: day }, []),
  tool('product', 'One product with its votes and newest comments.', { slug: text }, ['slug']),
  tool(
    'topic_launches',
    'Newest launches in a topic, such as artificial-intelligence or productivity.',
    { topic: text },
    ['topic'],
  ),
];

export function openProductHunt(net: Net, token: string): McpConnection {
  return {
    listTools: async () => ({ tools }),
    async callTool({ name, arguments: args }) {
      const value = typeof args.slug === 'string' ? args.slug : args.topic;
      let data: JsonObject;
      if (name === 'posts_of_day')
        data = await productHunt(
          net,
          token,
          `query($after: DateTime!, $before: DateTime!) { posts(order: VOTES, first: 20, postedAfter: $after, postedBefore: $before) { edges { node { ${summary} } } } }`,
          launchDay(typeof args.date === 'string' ? args.date : ''),
        );
      else if (name === 'product' && typeof value === 'string')
        data = await productHunt(
          net,
          token,
          `query($slug: String!) { post(slug: $slug) { ${summary} description website comments(first: 20, order: NEWEST) { edges { node { body createdAt votesCount user { name username } } } } } }`,
          { slug: value.slice(0, 200) },
        );
      else if (name === 'topic_launches' && typeof value === 'string')
        data = await productHunt(
          net,
          token,
          `query($topic: String!) { posts(topic: $topic, order: NEWEST, first: 20) { edges { node { ${summary} } } } }`,
          { topic: value.slice(0, 200) },
        );
      else throw new ApiError(400, 'This is not something Maxelle reads on Product Hunt.');
      return { content: [{ type: 'text', text: JSON.stringify(data) }] };
    },
    close: async () => {},
  };
}

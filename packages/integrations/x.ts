import { createHash } from 'node:crypto';
import { isObject, type JsonObject } from './contracts.js';
import { ApiError } from './errors.js';
import type { McpConnection } from './mcp.js';
import type { Net } from './web-api.js';
import { xLimits } from './x-text.js';

export const xScopes = 'tweet.read tweet.write users.read media.write offline.access';
const api = 'https://api.x.com/2/';

export interface XUser {
  id: string;
  username: string;
  name: string;
}
export interface XTokens {
  access: string;
  refresh: string;
  expires: number;
}

/** X answered and said no. */
export class XRefusal extends ApiError {}

const words = (value: unknown) =>
  typeof value === 'string' ? value.replace(/[\s\x00-\x1f\x7f]+/g, ' ').slice(0, 200) : '';

async function read(response: Response): Promise<JsonObject> {
  const body: unknown = await response.json().catch(() => null);
  const data = isObject(body) ? body : {};
  if (response.ok) return data;
  const first: unknown = Array.isArray(data.errors) ? data.errors[0] : undefined;
  const why =
    words(data.detail) ||
    words(data.error_description) ||
    words(isObject(first) ? first.message : '');
  if (response.status === 401) throw new XRefusal(401, 'Sign in to X again.');
  const message =
    response.status === 429
      ? 'X says there were too many requests. Try later.'
      : `X did not accept this (${response.status}).${why ? ' X says: ' + why : ''}`;
  // A server error says nothing about whether the request was carried out.
  if (response.status >= 500 || response.status === 408) throw new ApiError(502, message);
  throw new XRefusal(response.status, message);
}

export async function xRequest(
  net: Net,
  token: string,
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: JsonObject,
): Promise<JsonObject> {
  return read(
    await net(api + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );
}

const form = async (net: Net, path: string, fields: Record<string, string>) =>
  read(
    await net(api + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    }),
  );

export function authorizeUrl(
  clientId: string,
  redirect: string,
  state: string,
  verifier: string,
): URL {
  const url = new URL('https://x.com/i/oauth2/authorize');
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirect,
    scope: xScopes,
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  }).toString();
  return url;
}

export async function xTokens(
  net: Net,
  fields: Record<string, string>,
  now: number,
): Promise<XTokens> {
  const answer = await form(net, 'oauth2/token', fields);
  const { access_token: access, refresh_token: refresh, expires_in: seconds } = answer;
  if (typeof access !== 'string' || typeof refresh !== 'string')
    throw new ApiError(
      502,
      'X did not give a lasting sign-in. Check the scopes and the app type, then try again.',
    );
  return { access, refresh, expires: now + Number(seconds || 7200) * 1000 };
}

export async function xRevoke(net: Net, clientId: string, token: string): Promise<void> {
  await form(net, 'oauth2/revoke', { client_id: clientId, token });
}

export async function xMe(net: Net, token: string): Promise<XUser> {
  const { data } = await xRequest(net, token, 'GET', 'users/me');
  if (!isObject(data) || typeof data.id !== 'string' || typeof data.username !== 'string')
    throw new ApiError(502, 'X did not say who is signed in.');
  return { id: data.id, username: data.username, name: words(data.name) };
}

export const postId = (value: unknown): string => {
  if (typeof value !== 'string' || !/^\d{1,19}$/.test(value))
    throw new ApiError(400, 'That is not the number of a post.');
  return value;
};

const fields = 'tweet.fields=created_at,public_metrics';
const count = (value: unknown, least: number, most: number, usual: number) =>
  Math.min(most, Math.max(least, Math.round(Number(value)) || usual));

const text = { type: 'string' } as const;
const tool = (
  name: string,
  description: string,
  properties: JsonObject,
  required: string[],
  writes = false,
) => ({
  name,
  description,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
  annotations: { readOnlyHint: !writes, destructiveHint: name === 'delete_post' },
});
const pictures = {
  type: 'array',
  description: `Names of pictures attached in this conversation, at most ${xLimits.pictures}.`,
};

export const xToolList = [
  tool(
    'own_posts',
    'Own latest posts with likes, reposts, replies and views. Costs about $0.001 a post.',
    { limit: { type: 'integer', description: '5 to 20' } },
    [],
  ),
  tool(
    'mentions',
    'Latest posts that mention this account. Costs about $0.001 a post.',
    { limit: { type: 'integer', description: '5 to 20' } },
    [],
  ),
  tool(
    'search_posts',
    'Posts of the last 7 days that match a query. Costs about $0.005 a post.',
    { query: text, limit: { type: 'integer', description: '10 to 20' } },
    ['query'],
  ),
  tool(
    'create_post',
    `Prepare one post. At most ${xLimits.length} characters as X counts them, a link counts 23.`,
    { text, pictures },
    ['text'],
    true,
  ),
  tool(
    'create_thread',
    `Prepare a thread of 2 to ${xLimits.posts} posts of at most ${xLimits.length} characters each.`,
    { posts: { type: 'array' }, pictures },
    ['posts'],
    true,
  ),
  tool(
    'reply_to_post',
    'Draft a reply. The person sends it. X accepts it only when that author mentioned or quoted this account.',
    { post_id: text, text },
    ['post_id', 'text'],
    true,
  ),
  tool('delete_post', 'Delete an own post.', { post_id: text }, ['post_id'], true),
];

/** Reads for agents. Writing goes through the ledger in social.ts and never through a tool call. */
export function openX(net: Net, token: string, user: () => XUser | undefined): McpConnection {
  return {
    listTools: async () => ({ tools: xToolList }),
    async callTool({ name, arguments: args }) {
      const me = user();
      if (!me) throw new ApiError(401, 'Sign in to X again.');
      let path: string;
      if (name === 'own_posts')
        path = `users/${me.id}/tweets?max_results=${count(args.limit, 5, 20, 10)}&${fields}`;
      else if (name === 'mentions')
        path = `users/${me.id}/mentions?max_results=${count(args.limit, 5, 20, 10)}&${fields},author_id&expansions=author_id`;
      else if (name === 'search_posts') {
        const query = typeof args.query === 'string' ? args.query.slice(0, 512) : '';
        if (!query) throw new ApiError(400, 'Say what to search for.');
        path = `tweets/search/recent?query=${encodeURIComponent(query)}&max_results=${count(args.limit, 10, 20, 10)}&${fields},author_id&expansions=author_id`;
      } else throw new ApiError(403, 'Posts go out only from their card.');
      const { data, includes } = await xRequest(net, token, 'GET', path);
      const value = {
        posts: data ?? [],
        ...(isObject(includes) ? { people: includes.users } : {}),
      };
      return { content: [{ type: 'text', text: JSON.stringify(value) }] };
    },
    close: async () => {},
  };
}

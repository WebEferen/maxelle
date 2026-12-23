import { createRemoteJWKSet } from 'jose';
import { Pool } from 'pg';
import { cloud } from '../../../packages/sync/cloud.ts';
import { ServiceError, type Sql } from '../../../packages/sync/service.ts';
import { userOf } from './identity.ts';

const maxBody = 4_000_000;
const keys = createRemoteJWKSet(new URL('/.well-known/jwks.json', cloud.issuer));
let pool: Pool | undefined;

export async function withDatabase<T>(work: (sql: Sql) => Promise<T>): Promise<T> {
  pool ??= new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 3,
    idleTimeoutMillis: 5000,
    connectionTimeoutMillis: 8000,
  });
  const client = await pool.connect();
  try {
    return await work({
      query: (text, values) => client.query<Record<string, unknown>>(text, values),
    });
  } finally {
    client.release();
  }
}

const json = (status: number, body: unknown) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

function failure(error: unknown): Response {
  if (error instanceof ServiceError) return json(error.status, { error: error.message });
  console.error(error instanceof Error ? error.message : 'Unknown error');
  return json(500, { error: 'Something went wrong. Try again.' });
}

/** Signs the caller in, reads the body and answers. Only messages written here reach the caller. */
export function endpoint(
  work: (sql: Sql, user: string, body: unknown) => Promise<unknown>,
): (request: Request) => Promise<Response> {
  return signedIn((user, body) => withDatabase((sql) => work(sql, user, body)));
}

/** For slow work that must not hold a database connection all the time. */
export function signedIn(
  work: (user: string, body: unknown) => Promise<unknown>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    try {
      const user = await userOf(request.headers.get('authorization'), keys);
      let body: unknown;
      if (request.method === 'POST') {
        const text = await request.text();
        if (text.length > maxBody) throw new ServiceError(413, 'This request is too large.');
        try {
          body = JSON.parse(text);
        } catch {
          throw new ServiceError(400, 'This request is not valid.');
        }
      }
      return json(200, await work(user, body));
    } catch (error) {
      return failure(error);
    }
  };
}

/** For callers without an account. The work decides what an address is worth. */
export function open(
  work: (sql: Sql, request: Request) => Promise<unknown>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    try {
      if (Number(request.headers.get('content-length')) > maxBody)
        throw new ServiceError(413, 'This request is too large.');
      return json(202, await withDatabase((sql) => work(sql, request)));
    } catch (error) {
      return failure(error);
    }
  };
}

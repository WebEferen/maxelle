import { createRemoteJWKSet } from 'jose';
import { Pool } from 'pg';
import { cloud } from '../../../packages/sync/cloud.ts';
import { ServiceError, type Sql } from '../../../packages/sync/service.ts';
import { connection } from './database.ts';
import { accountFor, userOf, type Identity, type Keys } from './identity.ts';

const maxBody = 4_000_000;
const keys: Keys = {
  supabase: createRemoteJWKSet(new URL(cloud.auth + '/.well-known/jwks.json')),
};
let pool: Pool | undefined;

export async function withDatabase<T>(work: (sql: Sql) => Promise<T>): Promise<T> {
  pool ??= new Pool({
    ...connection(process.env.SUPABASE_DATABASE_URL ?? ''),
    max: 3,
    idleTimeoutMillis: 5000,
    connectionTimeoutMillis: 8000,
  });
  const client = await pool.connect();
  // Queries are unnamed and locks end with their transaction, as the transaction pooler needs.
  const sql: Sql = {
    query: (text, values) => client.query<Record<string, unknown>>(text, values),
  };
  try {
    return await work(sql);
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
  return authenticated((identity, body) =>
    withDatabase(async (sql) => work(sql, await accountFor(sql, identity), body)),
  );
}

/** For slow work that must not hold a database connection all the time. */
export function signedIn(
  work: (user: string, body: unknown) => Promise<unknown>,
): (request: Request) => Promise<Response> {
  return authenticated(async (identity, body) =>
    work(await withDatabase((sql) => accountFor(sql, identity)), body),
  );
}

/** Like `signedIn`, for work that answers by itself and notices when the caller leaves. */
export function streamed(
  work: (user: string, body: unknown, left: AbortSignal) => Promise<Response>,
): (request: Request) => Promise<Response> {
  return authenticated(async (identity, body, left) =>
    work(await withDatabase((sql) => accountFor(sql, identity)), body, left),
  );
}

function authenticated(
  work: (identity: Identity, body: unknown, left: AbortSignal) => Promise<unknown>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    try {
      const identity = await userOf(request.headers.get('authorization'), keys);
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
      const answer = await work(identity, body, request.signal);
      return answer instanceof Response ? answer : json(200, answer);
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

import { createRemoteJWKSet } from 'jose';
import { Pool } from 'pg';
import { cloud } from '../../../packages/sync/cloud.ts';
import { ServiceError, type Sql } from '../../../packages/sync/service.ts';
import { connection } from './database.ts';
import { accountFor, userOf, type Identity, type Keys } from './identity.ts';

const maxBody = 4_000_000;
const published = (base: string) => createRemoteJWKSet(new URL(base + '/.well-known/jwks.json'));
const supabase = published(cloud.auth);
const clerk = published(cloud.clerk.issuer);
/** `CLERK_SIGN_IN=off` turns the old sign-in off. */
const keys = (): Keys => ({
  supabase,
  ...(process.env.CLERK_SIGN_IN === 'off' ? {} : { clerk }),
});
let marked = false;
let pool: Pool | undefined;

export async function withDatabase<T>(work: (sql: Sql) => Promise<T>): Promise<T> {
  pool ??= new Pool({
    ...connection(process.env.DATABASE_URL ?? ''),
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
    if (!marked) {
      await sql.query('insert into maxelle.live default values on conflict do nothing');
      marked = true;
    }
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

function authenticated(
  work: (identity: Identity, body: unknown) => Promise<unknown>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    try {
      const identity = await userOf(request.headers.get('authorization'), keys());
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
      return json(200, await work(identity, body));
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

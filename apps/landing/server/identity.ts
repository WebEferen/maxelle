import { randomUUID } from 'node:crypto';
import { decodeJwt, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { cloud } from '../../../packages/sync/cloud.ts';
import { inTransaction, ServiceError, type Sql } from '../../../packages/sync/service.ts';

/** Who a sign-in provider says the caller is. The name of the provider outlives its addresses. */
export interface Identity {
  provider: 'supabase' | 'clerk';
  subject: string;
  email?: string;
}
export interface Keys {
  supabase: JWTVerifyGetKey;
  /** Missing once the old sign-in is turned off. */
  clerk?: JWTVerifyGetKey;
}

const isSupabase = (issuer: string) => (cloud.issuers as readonly string[]).includes(issuer);

function issuerOf(token: string): string | undefined {
  try {
    return decodeJwt(token).iss;
  } catch {
    return undefined;
  }
}

async function supabase(token: string, keys: JWTVerifyGetKey): Promise<JWTPayload | undefined> {
  const verified = await jwtVerify(token, keys, {
    issuer: [...cloud.issuers],
    audience: 'authenticated',
    algorithms: ['ES256'],
    requiredClaims: ['sub', 'exp'],
  }).catch(() => undefined);
  const claims = verified?.payload;
  const methods = Array.isArray(claims?.amr) ? claims.amr : [];
  return claims?.role === 'authenticated' &&
    claims.is_anonymous === false &&
    !methods.some((entry) => (entry as { method?: unknown } | null)?.method === 'password')
    ? claims
    : undefined;
}

/** A token of the desktop or phone app, or a session that began on this website. */
async function clerk(token: string, keys: JWTVerifyGetKey): Promise<JWTPayload | undefined> {
  const verified = await jwtVerify(token, keys, {
    issuer: cloud.clerk.issuer,
    algorithms: ['RS256'],
    requiredClaims: ['sub', 'exp'],
  }).catch(() => undefined);
  const claims = verified?.payload;
  return claims &&
    (claims.client_id === cloud.clerk.desktopClient ||
      claims.client_id === cloud.clerk.mobileClient ||
      (claims.client_id === undefined && claims.azp === cloud.origin))
    ? claims
    : undefined;
}

export async function userOf(authorization: string | null, keys: Keys): Promise<Identity> {
  const token = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/.exec(authorization ?? '')?.[1];
  const issuer = (token && issuerOf(token)) || '';
  const provider = isSupabase(issuer)
    ? 'supabase'
    : issuer === cloud.clerk.issuer
      ? 'clerk'
      : undefined;
  const claims =
    provider === 'supabase'
      ? await supabase(token!, keys.supabase)
      : provider === 'clerk' && keys.clerk
        ? await clerk(token!, keys.clerk)
        : undefined;
  if (!provider || !claims?.sub) throw new ServiceError(401, 'Sign in again.');
  const email = typeof claims.email === 'string' ? claims.email.slice(0, 200) : '';
  return { provider, subject: claims.sub, ...(email ? { email } : {}) };
}

/**
 * Our own id of the caller's account. The first sign-in makes the account. An email address never
 * joins two sign-ins here: only the move from the old service does that.
 */
export async function accountFor(sql: Sql, identity: Identity): Promise<string> {
  const { provider, subject, email } = identity;
  const find = async () =>
    (
      await sql.query(
        'select person_id from maxelle.identities where provider = $1 and subject = $2',
        [provider, subject],
      )
    ).rows[0];
  const row =
    (await find()) ??
    (await inTransaction(sql, async () => {
      await sql.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [
        provider + ' ' + subject,
      ]);
      const held = await find();
      if (held) return held;
      // The ids of the old service are in other tables already, so they stay as they are.
      const id = provider === 'clerk' ? subject : randomUUID();
      await sql.query(
        'insert into maxelle.people (id, email) values ($1, $2) on conflict (id) do nothing',
        [id, email ?? null],
      );
      await sql.query(
        'insert into maxelle.identities (provider, subject, person_id) values ($1, $2, $3)',
        [provider, subject, id],
      );
      return { person_id: id };
    }));
  // A token of a deleted account lives for a while longer.
  if (typeof row.person_id !== 'string') throw new ServiceError(401, 'Sign in again.');
  return row.person_id;
}

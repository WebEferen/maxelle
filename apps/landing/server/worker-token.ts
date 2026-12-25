import { createHmac, timingSafeEqual } from 'node:crypto';
import { ServiceError, type Sql } from '../../../packages/sync/service.ts';

/** Longer than any session of the worker. Turning the worker off ends it at once. */
export const workerTokenMs = 24 * 60 * 60_000;
const kind = 'mxw';

const mac = (key: string, payload: string) =>
  createHmac('sha256', key)
    .update('worker-token:' + payload)
    .digest('base64url');

export function workerToken(key: string, user: string, session: string, expires: number): string {
  const payload = Buffer.from(JSON.stringify({ u: user, s: session, e: expires })).toString(
    'base64url',
  );
  return [kind, payload, mac(key, payload)].join('.');
}

export const isWorkerToken = (authorization: string | null): boolean =>
  !!authorization?.startsWith(`Bearer ${kind}.`);

/** Whose worker is calling. It counts only while its session runs and the person has it on. */
export async function workerOwner(
  sql: Sql,
  key: string | undefined,
  authorization: string,
  now = Date.now(),
): Promise<string> {
  const refused = () => new ServiceError(401, 'Sign in again.');
  const [, payload = '', given = ''] = /^Bearer mxw\.([\w-]+)\.([\w-]+)$/.exec(authorization) ?? [];
  if (!key || key.length < 32 || !payload) throw refused();
  const expected = Buffer.from(mac(key, payload));
  const actual = Buffer.from(given);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) throw refused();
  const { u, s, e } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
    u: string;
    s: string;
    e: number;
  };
  if (e <= now) throw refused();
  const { rows } = await sql.query(
    `select 1 from maxelle.computer_sessions session
     join maxelle.workers worker on worker.user_id = session.user_id
     where session.id = $1 and session.user_id = $2 and session.kind = 'worker'
       and session.ended_at is null and session.deadline > $3`,
    [s, u, new Date(now).toISOString()],
  );
  if (!rows.length) throw refused();
  return u;
}

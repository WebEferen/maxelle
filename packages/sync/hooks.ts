import { closeEnvelope, toText, validKey } from './envelope.js';
import {
  inTransaction,
  object,
  refuse,
  ServiceError,
  textLimit,
  token,
  withAccount,
  type Sql,
} from './service.js';

/**
 * A place on maxelle.ai where other services leave events for a computer. The content is sealed for
 * that computer the moment it arrives, and the computer checks the sender's signature itself.
 */
export const hookLimits = { boxes: 20, waiting: 200, body: 256_000, days: 3, page: 50 } as const;
const pageLength = 2_500_000;

export interface HookMail {
  id: string;
  box: string;
  sealed: string;
}
/** What is inside, once the computer opens it. `body` is base64url of the exact bytes. */
export interface HookDelivery {
  headers: Record<string, string>;
  body: string;
}

const kept = /^(?:x-|webhook-|svix-|stripe-signature$|linear-|content-type$)/;
const ours = /^x-(?:forwarded|vercel|real-ip|matched|invocation|middleware)/;
/** Only what a sender uses to name and sign an event. Nothing about the network path. */
export function senderHeaders(headers: Iterable<[string, string]>): Record<string, string> {
  const found: Record<string, string> = {};
  let size = 0;
  for (const [name, value] of headers) {
    const key = name.toLowerCase();
    if (!kept.test(key) || ours.test(key)) continue;
    size += key.length + value.length;
    if (size > 8000) break;
    found[key] = value;
  }
  return found;
}

/** The computer says which boxes it has and what it already took, and gets what is waiting. */
export async function tendHooks(
  sql: Sql,
  user: string,
  input: unknown,
): Promise<{ mail: HookMail[] }> {
  const body = object(input);
  const proof = token(body.proof);
  const device = token(body.device);
  if (!Array.isArray(body.boxes) || body.boxes.length > hookLimits.boxes) return refuse();
  if (!Array.isArray(body.got) || body.got.length > hookLimits.page) return refuse();
  const boxes = body.boxes.map((value) => token(value));
  const got = body.got.map((value) => token(value));
  const open = token(body.open, 100);
  if (boxes.some((box) => box.length < 40) || !(await validKey(open))) return refuse();
  return inTransaction(sql, async () => {
    await withAccount(sql, user, proof, false);
    await sql.query(
      'delete from maxelle.hook_mail using maxelle.hook_boxes where hook_mail.box = hook_boxes.id and hook_boxes.user_id = $1 and hook_mail.id = any($2::text[])',
      [user, got],
    );
    await sql.query(
      'delete from maxelle.hook_boxes where user_id = $1 and device = $2 and id <> all($3::text[])',
      [user, device, boxes],
    );
    await sql.query(
      `insert into maxelle.hook_boxes (id, user_id, device, open)
       select unnest($3::text[]), $1, $2, $4
       on conflict (id) do update set open = excluded.open
       where hook_boxes.user_id = excluded.user_id and hook_boxes.device = excluded.device`,
      [user, device, boxes, open],
    );
    await sql.query(
      'delete from maxelle.hook_mail where created_at < now() - make_interval(days => $1)',
      [hookLimits.days],
    );
    const { rows } = await sql.query(
      `select id, box, sealed from (
         select m.id, m.box, m.sealed, m.created_at,
           sum(length(m.sealed)) over (order by m.created_at, m.id) - length(m.sealed) as before
         from maxelle.hook_mail m join maxelle.hook_boxes b on b.id = m.box
         where b.user_id = $1 and b.device = $2
         order by m.created_at, m.id limit $3
       ) sized where before < $4 order by created_at, id`,
      [user, device, hookLimits.page, pageLength],
    );
    return {
      mail: rows.map((row) => ({
        id: String(row.id),
        box: String(row.box),
        sealed: String(row.sealed),
      })),
    };
  });
}

/** Anyone who knows the address may leave something, so it is small and there is a limit. */
export async function leaveHook(
  sql: Sql,
  box: string,
  headers: Iterable<[string, string]>,
  body: Uint8Array,
): Promise<{ accepted: true }> {
  if (body.length > hookLimits.body) throw new ServiceError(413, 'This event is too large.');
  const missing = () => new ServiceError(404, 'There is nothing at this address.');
  if (box.length > textLimit || !/^[A-Za-z0-9_-]{40,}$/.test(box)) throw missing();
  const { rows } = await sql.query(
    `select open, (select count(*) from maxelle.hook_mail where box = $1) as waiting
     from maxelle.hook_boxes where id = $1`,
    [box],
  );
  const [found] = rows;
  if (!found) throw missing();
  if (Number(found.waiting) >= hookLimits.waiting)
    throw new ServiceError(429, 'Too many events are waiting for this computer.');
  const delivery: HookDelivery = { headers: senderHeaders(headers), body: toText(body) };
  const id = crypto.randomUUID();
  // The computer may have taken the address away in the meantime.
  await sql.query(
    `insert into maxelle.hook_mail (id, box, sealed) select $1, id, $3 from maxelle.hook_boxes where id = $2`,
    [id, box, await closeEnvelope(String(found.open), box, delivery)],
  );
  return { accepted: true };
}

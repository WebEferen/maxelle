/**
 * Copies the accounts of Clerk and the rows of the old database into Supabase. The old side is only
 * read. Prints counts and checksums, never addresses or contents.
 *
 *   node scripts/move-to-supabase.ts           counts what there is, writes nothing
 *   node scripts/move-to-supabase.ts --write   copies, while the service still uses the old database
 *   node scripts/move-to-supabase.ts --links   adds accounts that are new in Clerk, safe at any time
 */
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { connection } from '../apps/landing/server/database.ts';
import { paid } from '../apps/landing/server/plan.ts';
import { cloud } from '../packages/sync/cloud.ts';
import type { PaidPlan } from '../packages/sync/plan.ts';
import { inTransaction, type Sql } from '../packages/sync/service.ts';

/** In an order their references allow, each with the columns that order its rows. */
export const tables = [
  ['accounts', 'user_id'],
  ['records', 'user_id, id'],
  ['devices', 'user_id, id'],
  ['alerts', 'user_id, id'],
  ['parcels', 'user_id, id'],
  ['hook_boxes', 'id'],
  ['hook_mail', 'id'],
  ['customers', 'user_id'],
  ['billing_events', 'id'],
  ['credits', 'source'],
  ['computer_sessions', 'id'],
] as const;

export interface ClerkUser {
  id: string;
  /** Only a verified primary address. */
  email?: string;
  plan?: PaidPlan;
  billed: boolean;
  wrote?: PaidPlan;
  hand?: PaidPlan;
}

export function clerkUser(value: unknown): ClerkUser {
  const person = value as {
    id: string;
    public_metadata?: { plan?: unknown };
    private_metadata?: { billing?: { wrote?: unknown; hand?: unknown } };
    primary_email_address_id?: string;
    email_addresses?: {
      id: string;
      email_address: string;
      verification?: { status?: string } | null;
    }[];
  };
  const primary = person.email_addresses?.find(({ id }) => id === person.primary_email_address_id);
  const billing = person.private_metadata?.billing;
  const plan = paid(person.public_metadata?.plan);
  const wrote = paid(billing?.wrote);
  const hand = paid(billing?.hand);
  return {
    id: person.id,
    ...(primary?.verification?.status === 'verified'
      ? { email: primary.email_address.toLowerCase() }
      : {}),
    ...(plan ? { plan } : {}),
    billed: !!billing,
    ...(wrote ? { wrote } : {}),
    ...(hand ? { hand } : {}),
  };
}

/** The users of Supabase Auth. */
export interface Accounts {
  list(): Promise<{ id: string; email: string; confirmed: boolean }[]>;
  /** A user whose address counts as verified. */
  create(email: string): Promise<string>;
  confirm(id: string): Promise<void>;
}

export interface Report {
  users: number;
  verified: number;
  paid: number;
  created: number;
  /** Addresses that already belong to another account with something in it. Sort out by hand. */
  conflicts: number;
  tables: Record<string, { rows: number; checksum: string }>;
}

async function fingerprint(sql: Sql, table: string) {
  const { rows } = await sql.query(
    `select count(*)::text as rows, coalesce(md5(string_agg(line, '' order by line)), '') as checksum
     from (select md5(to_jsonb(t)::text) as line from ${table} t) lines`,
  );
  return { rows: Number(rows[0]!.rows), checksum: String(rows[0]!.checksum) };
}

const exists = async (sql: Sql, table: string) =>
  (await sql.query('select to_regclass($1) is not null as there', [table])).rows[0]!.there === true;

/** Whether an account made by a sign-in on the new side holds nothing that would be lost. */
async function empty(sql: Sql, id: string): Promise<boolean> {
  const { rows } = await sql.query(
    `select exists (select 1 from maxelle.accounts where user_id = $1)
       or exists (select 1 from maxelle.customers where user_id = $1)
       or exists (select 1 from maxelle.credits where user_id = $1)
       or exists (select 1 from maxelle.computer_sessions where user_id = $1)
       or exists (select 1 from maxelle.people where id = $1 and plan is not null) as held`,
    [id],
  );
  return rows[0]!.held === false;
}

/** `fresh` is before the switch, when Clerk still says what is true about a person. */
async function link(sql: Sql, user: ClerkUser, subject: string | undefined, fresh: boolean) {
  const identity = async (provider: string, name: string) =>
    (
      await sql.query(
        'select person_id from maxelle.identities where provider = $1 and subject = $2',
        [provider, name],
      )
    ).rows[0];
  const add = (provider: string, name: string) =>
    sql.query('insert into maxelle.identities (provider, subject, person_id) values ($1, $2, $3)', [
      provider,
      name,
      user.id,
    ]);
  const old = await identity('clerk', user.id);
  // Deleted on the new side.
  if (old && old.person_id === null) return true;
  await sql.query(
    `insert into maxelle.people (id, email, plan, billing_wrote, billing_hand, billed)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (id) do ${
       fresh
         ? `update set email = excluded.email, plan = excluded.plan, billed = excluded.billed,
              billing_wrote = excluded.billing_wrote, billing_hand = excluded.billing_hand`
         : 'nothing'
     }`,
    [
      user.id,
      user.email ?? null,
      user.plan ?? null,
      user.wrote ?? null,
      user.hand ?? null,
      user.billed,
    ],
  );
  if (!old) await add('clerk', user.id);
  if (!subject) return true;
  const held = await identity('supabase', subject);
  if (!held) await add('supabase', subject);
  else if (held.person_id !== user.id) {
    const other = held.person_id;
    if (typeof other !== 'string' || !(await empty(sql, other))) return false;
    await sql.query(
      "update maxelle.identities set person_id = $2 where provider = 'supabase' and subject = $1",
      [subject, user.id],
    );
    await sql.query('delete from maxelle.people where id = $1', [other]);
  }
  return true;
}

export async function move({
  from,
  to,
  users,
  accounts,
  mode,
}: {
  from: Sql;
  to: Sql;
  users: ClerkUser[];
  accounts: Accounts;
  mode: 'count' | 'write' | 'links';
}): Promise<Report> {
  const report: Report = {
    users: users.length,
    verified: users.filter((user) => user.email).length,
    paid: users.filter((user) => user.plan).length,
    created: 0,
    conflicts: 0,
    tables: {},
  };
  await from.query('begin transaction isolation level repeatable read read only');
  try {
    await from.query("set local timezone = 'UTC'");
    const present = new Set<string>();
    for (const [table] of tables) {
      const there = await exists(from, 'public.' + table);
      if (there) present.add(table);
      report.tables[table] = there
        ? await fingerprint(from, 'public.' + table)
        : { rows: 0, checksum: '' };
    }
    if (mode === 'count') return report;

    const subjects = new Map<string, string>();
    const known = new Map((await accounts.list()).map((entry) => [entry.email, entry]));
    for (const { email } of users) {
      if (!email) continue;
      const found = known.get(email);
      if (!found) {
        subjects.set(email, await accounts.create(email));
        report.created++;
        continue;
      }
      if (!found.confirmed) await accounts.confirm(found.id);
      subjects.set(email, found.id);
    }

    await inTransaction(to, async () => {
      await to.query("set local timezone = 'UTC'");
      if (mode === 'write') {
        await to.query('lock table maxelle.live in exclusive mode');
        if ((await to.query('select 1 from maxelle.live')).rows.length)
          throw new Error(
            'The new database already serves people, so nothing was copied over it. Use --links.',
          );
        for (const [table] of [...tables].reverse()) await to.query('delete from maxelle.' + table);
      }
      for (const user of users)
        if (!(await link(to, user, user.email && subjects.get(user.email), mode === 'write')))
          report.conflicts++;
      if (mode !== 'write') return;
      for (const [table, order] of tables) {
        if (!present.has(table)) continue;
        for (let offset = 0; ; offset += 50) {
          const { rows } = await from.query(
            `select to_jsonb(t)::text as line from public.${table} t order by ${order} limit 50 offset $1`,
            [offset],
          );
          if (!rows.length) break;
          await to.query(
            `insert into maxelle.${table}
             select * from jsonb_populate_recordset(null::maxelle.${table}, $1::jsonb)`,
            ['[' + rows.map((row) => String(row.line)).join() + ']'],
          );
        }
        const copied = await fingerprint(to, 'maxelle.' + table);
        const wanted = report.tables[table]!;
        if (copied.rows !== wanted.rows || copied.checksum !== wanted.checksum)
          throw new Error(`The copy of ${table} differs, so nothing was kept.`);
      }
    });
    return report;
  } finally {
    await from.query('rollback').catch(() => {});
  }
}

export async function clerkUsers(secret: string, request = fetch): Promise<ClerkUser[]> {
  const users: ClerkUser[] = [];
  for (let offset = 0; ; offset += 500) {
    const response = await request(
      `https://api.clerk.com/v1/users?limit=500&offset=${offset}&order_by=%2Bcreated_at`,
      { headers: { Authorization: 'Bearer ' + secret }, signal: AbortSignal.timeout(30_000) },
    );
    if (!response.ok) throw new Error('Clerk answered ' + response.status);
    const page = (await response.json()) as unknown[];
    users.push(...page.map(clerkUser));
    if (page.length < 500) return users;
  }
}

export function supabaseAccounts(secret: string, request = fetch): Accounts {
  const call = async (method: string, path: string, body?: object) => {
    const response = await request(cloud.auth + '/admin/users' + path, {
      method,
      headers: {
        apikey: secret,
        Authorization: 'Bearer ' + secret,
        'Content-Type': 'application/json',
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error('Supabase Auth answered ' + response.status);
    return (await response.json()) as Record<string, unknown>;
  };
  return {
    async list() {
      const all = [];
      for (let page = 1; ; page++) {
        const { users } = (await call('GET', `?page=${page}&per_page=200`)) as {
          users: { id: string; email?: string; email_confirmed_at?: string | null }[];
        };
        all.push(
          ...users.map((user) => ({
            id: user.id,
            email: (user.email ?? '').toLowerCase(),
            confirmed: !!user.email_confirmed_at,
          })),
        );
        if (users.length < 200) return all;
      }
    },
    create: async (email) => String((await call('POST', '', { email, email_confirm: true })).id),
    async confirm(id) {
      await call('PUT', '/' + encodeURIComponent(id), { email_confirm: true });
    },
  };
}

async function main(): Promise<void> {
  const flags = process.argv.slice(2);
  const mode = flags.includes('--write') ? 'write' : flags.includes('--links') ? 'links' : 'count';
  const needed = (name: string): string => {
    const value = process.env[name];
    if (!value) throw new Error(name + ' is needed.');
    return value;
  };
  const from = new Client(connection(needed('OLD_DATABASE_URL')));
  const to = mode === 'count' ? undefined : new Client(connection(needed('DATABASE_URL')));
  const accounts = supabaseAccounts(mode === 'count' ? '' : needed('SUPABASE_SECRET_KEY'));
  const users = await clerkUsers(needed('CLERK_SECRET_KEY'));
  await from.connect();
  try {
    await to?.connect();
    const report = await move({ from, to: to ?? from, users, accounts, mode });
    console.log(
      mode === 'count' ? 'Nothing was written.' : 'Done.',
      `\nClerk users: ${report.users}, with a verified address: ${report.verified}, paid: ${report.paid}`,
      `\nMade in Supabase: ${report.created}, conflicts: ${report.conflicts}`,
    );
    console.table(report.tables);
  } finally {
    await from.end();
    await to?.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main().catch((error: unknown) => {
    // Only the message: the details of a database error can name a row.
    console.error(error instanceof Error ? error.message : 'The move failed.');
    process.exitCode = 1;
  });

/** For the owner: `node scripts/set-plan.ts <email or account id> <basic|premium|ultimate>`. */
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { connection } from '../apps/landing/server/database.ts';
import type { Sql } from '../packages/sync/service.ts';

export async function setPlan(sql: Sql, who: string, plan: string): Promise<string> {
  if (plan !== 'basic' && plan !== 'premium' && plan !== 'ultimate')
    throw new Error('The plan is basic, premium or ultimate.');
  const { rows } = await sql.query(
    'select id from maxelle.people where id = $1 or lower(email) = lower($1)',
    [who],
  );
  if (rows.length !== 1)
    throw new Error(
      rows.length ? 'Several accounts match. Give the account id.' : 'No account matches.',
    );
  const id = String(rows[0]!.id);
  await sql.query('update maxelle.people set plan = $2 where id = $1', [
    id,
    plan === 'basic' ? null : plan,
  ]);
  return id;
}

async function main(): Promise<void> {
  const [who, plan] = process.argv.slice(2);
  const address = process.env.SUPABASE_DATABASE_URL;
  if (!who || !plan || !address)
    throw new Error('SUPABASE_DATABASE_URL and two arguments are needed: the person and the plan.');
  const db = new Client(connection(address));
  await db.connect();
  try {
    const id = await setPlan(db, who, plan);
    console.log(`Account ${id} is now on ${plan}.`);
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

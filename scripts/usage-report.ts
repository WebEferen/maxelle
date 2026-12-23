/** For the owner: `node scripts/usage-report.ts 2026-12`. Totals only, nobody is named. */
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { connection } from '../apps/landing/server/database.ts';
import type { Sql } from '../packages/sync/service.ts';

export async function usageReport(sql: Sql, month: string): Promise<string> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Give the month as 2026-12.');
  const from = new Date(month + '-01T00:00:00Z');
  const to = new Date(from);
  to.setUTCMonth(to.getUTCMonth() + 1);
  const range = [from.toISOString(), to.toISOString()];
  const rows = async (text: string) => (await sql.query(text, range)).rows;
  const usd = (micro: unknown) => '$' + (Number(micro) / 1_000_000).toFixed(2);
  const inMonth = 'started_at >= $1 and started_at < $2';

  const models = await rows(
    `select model, count(*) as requests, count(distinct user_id) as people,
       coalesce(sum(input_tokens), 0) as input, coalesce(sum(output_tokens), 0) as output,
       coalesce(sum(charged), 0) as charged, coalesce(sum(coalesce(cost, held)), 0) as cost
     from maxelle.usage where unit = 'models' and ${inMonth} group by model order by model`,
  );
  const [all] = await rows(
    `select count(distinct user_id) as people, coalesce(sum(charged), 0) as charged,
       coalesce(sum(coalesce(cost, held)), 0) as cost
     from maxelle.usage where unit = 'models' and ${inMonth}`,
  );
  const [minutes] = await rows(
    `select count(distinct user_id) as people, coalesce(sum(charged), 0) as minutes
     from maxelle.usage where unit = 'minutes' and ${inMonth}`,
  );
  const [computer] = await rows(
    `select count(*) as sessions, count(distinct user_id) as people,
       coalesce(sum(extract(epoch from
         least(coalesce(ended_at, deadline), $2::timestamptz) - greatest(started_at, $1::timestamptz)
       )), 0) as seconds
     from maxelle.computer_sessions
     where coalesce(ended_at, deadline) > $1 and started_at < $2`,
  );
  const money = await rows(
    `select kind, coalesce(sum(amount), 0) as amount from maxelle.credits
     where kind <> 'use' and at >= $1 and at < $2 group by kind order by kind`,
  );

  return [
    `Usage in ${month} (UTC)`,
    '',
    `Models: ${all!.people} people, charged ${usd(all!.charged)}, cost us up to ${usd(all!.cost)}`,
    ...models.map(
      (row) =>
        `  ${row.model}: ${row.requests} requests, ${row.people} people, ${row.input} tokens in, ` +
        `${row.output} out, charged ${usd(row.charged)}, cost ${usd(row.cost)}`,
    ),
    `Minutes: ${minutes!.minutes} by ${minutes!.people} people`,
    `Cloud computer: ${(Number(computer!.seconds) / 3600).toFixed(1)} h in ${computer!.sessions} ` +
      `sessions of ${computer!.people} people`,
    'Credits added and taken back: ' +
      (money.map((row) => `${row.kind} ${usd(row.amount)}`).join(', ') || 'none'),
  ].join('\n');
}

async function main(): Promise<void> {
  const [month] = process.argv.slice(2);
  const address = process.env.SUPABASE_DATABASE_URL;
  if (!month || !address)
    throw new Error('SUPABASE_DATABASE_URL and the month are needed, as 2026-12.');
  const db = new Client(connection(address));
  await db.connect();
  try {
    console.log(await usageReport(db, month));
  } finally {
    await db.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

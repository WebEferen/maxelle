import { callsOpen, type Billing, type Plan } from '../../../packages/sync/plan.ts';
import type { Sql } from '../../../packages/sync/service.ts';
import { minutesState } from './ledger.ts';

/** What the account answer says about things that are counted, beside the money. */
export async function withMetering(
  sql: Sql,
  user: string,
  plan: Plan | undefined,
  billing: Billing,
  { modelsKey = !!process.env.GEMINI_API_KEY, calls = callsOpen, now = Date.now() } = {},
): Promise<Billing> {
  const minutes = calls && plan ? await minutesState(sql, user, plan, now) : undefined;
  return {
    ...billing,
    ...(plan === 'ultimate' && modelsKey ? { models: true } : {}),
    ...(minutes ? { minutes } : {}),
  };
}

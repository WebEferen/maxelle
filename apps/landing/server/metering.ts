import {
  callsOpen,
  includedMinutes,
  meetingBotsOpen,
  type Billing,
  type Plan,
} from '../../../packages/sync/plan.ts';
import type { Sql } from '../../../packages/sync/service.ts';
import { balance, minutesState, quotaLeft } from './ledger.ts';

/** What the account answer says about things that are counted, beside the money. */
export async function withMetering(
  sql: Sql,
  user: string,
  plan: Plan | undefined,
  billing: Billing,
  { modelsKey = false, calls = callsOpen, meetings = meetingBotsOpen, now = Date.now() } = {},
): Promise<Billing> {
  const minutes =
    (calls || meetings) && plan ? await minutesState(sql, user, plan, now) : undefined;
  const quota = plan && modelsKey ? await quotaLeft(sql, user, plan, now) : undefined;
  return {
    ...billing,
    // The month's part may have been added just now.
    ...(quota ? { quota, credits: Math.max(0, await balance(sql, 'models', user, now)) } : {}),
    ...(quota ? { models: true } : {}),
    ...(minutes ? { minutes } : {}),
    ...(meetings && plan && includedMinutes[plan] ? { meetingBot: true } : {}),
  };
}

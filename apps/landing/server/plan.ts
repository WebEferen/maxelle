import { planOf, type PaidPlan, type Plan } from '../../../packages/sync/plan.ts';
import type { Sql } from '../../../packages/sync/service.ts';

/** The plan is kept with the account, where only this service and its owner can set it. */
export async function planFor(sql: Sql, user: string): Promise<Plan | undefined> {
  try {
    const { rows } = await sql.query('select plan from maxelle.people where id = $1', [user]);
    return planOf(rows[0]?.plan);
  } catch {
    return undefined;
  }
}

export interface Person {
  plan?: PaidPlan;
  /** What billing last wrote as the plan, and the plan that was granted by hand under it. */
  billing?: { wrote?: PaidPlan; hand?: PaidPlan };
  email?: string;
}
export interface People {
  /** Nothing means the account no longer exists. Any other failure throws. */
  read(user: string): Promise<Person | undefined>;
  write(user: string, plan: PaidPlan | null, hand: PaidPlan | null): Promise<void>;
}

export const paid = (value: unknown): PaidPlan | undefined => {
  const plan = planOf(value);
  return plan === 'basic' ? undefined : plan;
};

export function databasePeople(sql: Sql): People {
  return {
    async read(user) {
      const { rows } = await sql.query(
        'select email, plan, billing_wrote, billing_hand, billed from maxelle.people where id = $1',
        [user],
      );
      const row = rows[0];
      if (!row) return undefined;
      const plan = paid(row.plan);
      const wrote = paid(row.billing_wrote);
      const hand = paid(row.billing_hand);
      return {
        ...(plan ? { plan } : {}),
        ...(row.billed
          ? { billing: { ...(wrote ? { wrote } : {}), ...(hand ? { hand } : {}) } }
          : {}),
        ...(typeof row.email === 'string' && row.email ? { email: row.email } : {}),
      };
    },
    async write(user, plan, hand) {
      await sql.query(
        'update maxelle.people set plan = $2, billing_wrote = $2, billing_hand = $3, billed = true where id = $1',
        [user, plan, hand],
      );
    },
  };
}

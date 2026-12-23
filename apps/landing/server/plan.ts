import { planOf, type PaidPlan, type Plan } from '../../../packages/sync/plan.ts';

/** The plan is kept with the account in Clerk, where only this service and its owner can set it. */
export async function planFor(
  user: string,
  secret = process.env.CLERK_SECRET_KEY,
  request = fetch,
): Promise<Plan | undefined> {
  if (!secret) return undefined;
  try {
    const response = await request('https://api.clerk.com/v1/users/' + encodeURIComponent(user), {
      headers: { Authorization: 'Bearer ' + secret },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return undefined;
    const person = (await response.json()) as { public_metadata?: { plan?: unknown } };
    return planOf(person.public_metadata?.plan);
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
  /** Nothing means the sign-in no longer exists. Any other failure throws. */
  read(user: string): Promise<Person | undefined>;
  write(user: string, plan: PaidPlan | null, hand: PaidPlan | null): Promise<void>;
}

const paid = (value: unknown): PaidPlan | undefined => {
  const plan = planOf(value);
  return plan === 'basic' ? undefined : plan;
};

export function clerkPeople(
  secret = process.env.CLERK_SECRET_KEY,
  request: typeof fetch = fetch,
): People {
  const call = async (path: string, body?: unknown) => {
    if (!secret) throw new Error('CLERK_SECRET_KEY is not set.');
    return request('https://api.clerk.com/v1/users/' + path, {
      headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { method: 'PATCH', body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(5000),
    });
  };
  return {
    async read(user) {
      const response = await call(encodeURIComponent(user));
      if (response.status === 404) return undefined;
      if (!response.ok) throw new Error('Clerk answered ' + response.status);
      const person = (await response.json()) as {
        public_metadata?: { plan?: unknown };
        private_metadata?: { billing?: { wrote?: unknown; hand?: unknown } };
        primary_email_address_id?: string;
        email_addresses?: { id: string; email_address: string }[];
      };
      const plan = paid(person.public_metadata?.plan);
      const billing = person.private_metadata?.billing;
      const wrote = paid(billing?.wrote);
      const hand = paid(billing?.hand);
      const email = person.email_addresses?.find(
        ({ id }) => id === person.primary_email_address_id,
      )?.email_address;
      return {
        ...(plan ? { plan } : {}),
        ...(billing ? { billing: { ...(wrote ? { wrote } : {}), ...(hand ? { hand } : {}) } } : {}),
        ...(email ? { email } : {}),
      };
    },
    /** Clerk merges metadata, and null removes a key. */
    async write(user, plan, hand) {
      const response = await call(encodeURIComponent(user) + '/metadata', {
        public_metadata: { plan },
        private_metadata: { billing: { wrote: plan, hand } },
      });
      if (!response.ok) throw new Error('Clerk answered ' + response.status);
    },
  };
}

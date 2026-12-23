import { planOf, type Plan } from '../../../packages/sync/plan.ts';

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

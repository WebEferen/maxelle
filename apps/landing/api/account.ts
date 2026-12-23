import { accountExists, removeAccount } from '../../../packages/sync/service.ts';
import { billingState, settingsFrom } from '../server/billing.ts';
import { eraseComputer } from '../server/computer.ts';
import { deleteAccount } from '../server/deletion.ts';
import { endpoint, signedIn, withDatabase } from '../server/http.ts';
import { withMetering } from '../server/metering.ts';
import { planFor } from '../server/plan.ts';
import { computerParts } from '../server/service.ts';

export const GET = endpoint(async (sql, user) => {
  const account = await accountExists(sql, user);
  const plan = await planFor(sql, user);
  // Sign-in and syncing must keep working when Stripe does not answer.
  const billing = await billingState(settingsFrom(), sql, user).catch(() => undefined);
  return {
    ...account,
    id: user,
    ...(plan ? { plan } : {}),
    ...(billing ? { billing: await withMetering(sql, user, plan, billing) } : {}),
  };
});

async function eraseOwnComputer(user: string): Promise<void> {
  const computer = computerParts();
  if (computer) await eraseComputer(computer, user);
}

const eraseCopy = signedIn(async (user) => {
  // The computer goes first, so a failure leaves the account to try again with.
  await eraseOwnComputer(user);
  return withDatabase((sql) => removeAccount(sql, user));
});
const eraseEverything = signedIn((user) =>
  withDatabase((sql) =>
    deleteAccount(sql, user, {
      async charging() {
        const billing = await billingState(settingsFrom(), sql, user);
        return billing.subscribed && !billing.endsAt;
      },
      computer: () => eraseOwnComputer(user),
      supabaseSecret: process.env.SUPABASE_SECRET_KEY,
    }),
  ),
);

/** `?everything=1` deletes the account too. Without it only the synced copy goes. */
export const DELETE = (request: Request): Promise<Response> =>
  new URL(request.url).searchParams.get('everything') === '1'
    ? eraseEverything(request)
    : eraseCopy(request);

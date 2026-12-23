import { accountExists, removeAccount } from '../../../packages/sync/service.ts';
import { billingState, settingsFrom } from '../server/billing.ts';
import { eraseComputer } from '../server/computer.ts';
import { endpoint } from '../server/http.ts';
import { planFor } from '../server/plan.ts';
import { computerParts } from '../server/service.ts';

export const GET = endpoint(async (sql, user) => {
  const [account, plan] = await Promise.all([accountExists(sql, user), planFor(user)]);
  // Sign-in and syncing must keep working when Stripe does not answer.
  const billing = await billingState(settingsFrom(), sql, user).catch(() => undefined);
  return { ...account, ...(plan ? { plan } : {}), ...(billing ? { billing } : {}) };
});
export const DELETE = endpoint(async (sql, user) => {
  // The computer goes first, so a failure leaves the account to try again with.
  const computer = computerParts();
  if (computer) await eraseComputer(computer, user);
  return removeAccount(sql, user);
});

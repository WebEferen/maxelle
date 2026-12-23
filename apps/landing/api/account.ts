import { accountExists, removeAccount } from '../../../packages/sync/service.ts';
import { eraseComputer } from '../server/computer.ts';
import { endpoint } from '../server/http.ts';
import { planFor } from '../server/plan.ts';
import { computerParts } from '../server/service.ts';

export const GET = endpoint(async (sql, user) => {
  const [account, plan] = await Promise.all([accountExists(sql, user), planFor(user)]);
  return { ...account, ...(plan ? { plan } : {}) };
});
export const DELETE = endpoint(async (sql, user) => {
  // The computer goes first, so a failure leaves the account to try again with.
  const computer = computerParts();
  if (computer) await eraseComputer(computer, user);
  return removeAccount(sql, user);
});

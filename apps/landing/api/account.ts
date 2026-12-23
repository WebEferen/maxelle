import { accountExists, removeAccount } from '../../../packages/sync/service.ts';
import { endpoint } from '../server/http.ts';
import { planFor } from '../server/plan.ts';

export const GET = endpoint(async (sql, user) => {
  const [account, plan] = await Promise.all([accountExists(sql, user), planFor(user)]);
  return { ...account, ...(plan ? { plan } : {}) };
});
export const DELETE = endpoint((sql, user) => removeAccount(sql, user));

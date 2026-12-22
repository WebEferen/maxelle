import { accountExists, removeAccount } from '../../../packages/sync/service.ts';
import { endpoint } from '../server/http.ts';

export const GET = endpoint((sql, user) => accountExists(sql, user));
export const DELETE = endpoint((sql, user) => removeAccount(sql, user));

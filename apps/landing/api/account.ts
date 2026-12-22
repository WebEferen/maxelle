import { removeAccount } from '../../../packages/sync/service.ts';
import { endpoint } from '../server/http.ts';

export const DELETE = endpoint((sql, user) => removeAccount(sql, user));

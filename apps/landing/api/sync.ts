import { synchronizeAccount } from '../../../packages/sync/service.ts';
import { endpoint } from '../server/http.ts';

export const POST = endpoint(synchronizeAccount, { worker: true });

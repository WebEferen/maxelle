import { connections } from '../server/connections.ts';
import { signedIn, withDatabase } from '../server/http.ts';

export const POST = signedIn(
  (user, body, byWorker) => withDatabase((sql) => connections(sql, user, body, byWorker)),
  { worker: true },
);

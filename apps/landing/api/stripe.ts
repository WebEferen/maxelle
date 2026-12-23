import { settingsFrom, webhook } from '../server/billing.ts';
import { withDatabase } from '../server/http.ts';

export const POST = (request: Request): Promise<Response> =>
  webhook(settingsFrom(), request, withDatabase);

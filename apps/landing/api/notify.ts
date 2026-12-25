import { sendNotice } from '../../../packages/sync/service.ts';
import { sendPushes } from '../server/expo.ts';
import { endpoint } from '../server/http.ts';

const open = endpoint((sql, user, body) => sendNotice(sql, user, body, sendPushes), {
  worker: true,
});

/** Closed until the schedule's secret and the key of the push service are both set. */
export function POST(request: Request): Promise<Response> | Response {
  if (!process.env.CRON_SECRET || !process.env.EXPO_ACCESS_TOKEN)
    return Response.json({ error: 'Notifications are not set up.' }, { status: 503 });
  return open(request);
}

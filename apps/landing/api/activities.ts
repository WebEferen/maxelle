import { activities } from '../server/activities.ts';
import { apnsFrom } from '../server/apns.ts';
import { sendPushes } from '../server/expo.ts';
import { endpoint } from '../server/http.ts';

const apns = apnsFrom();
const answer =
  apns &&
  endpoint((sql, user, body) => activities(sql, user, body, apns, new Date(), sendPushes), {
    worker: true,
  });

/** Closed until the key of Apple's push service is set, and then the apps go on as before. */
export function POST(request: Request): Promise<Response> | Response {
  return answer
    ? answer(request)
    : Response.json({ error: 'Live updates are not set up.' }, { status: 503 });
}

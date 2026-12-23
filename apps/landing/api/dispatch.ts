import { createHash, timingSafeEqual } from 'node:crypto';
import { dispatchAlerts } from '../../../packages/sync/service.ts';
import { sweepObjects } from '../server/documents.ts';
import { sendPushes } from '../server/expo.ts';
import { withDatabase } from '../server/http.ts';
import { documentParts } from '../server/service.ts';

const digest = (text: string) => createHash('sha256').update(text).digest();

/** Meant for a schedule. It stays closed until CRON_SECRET is set, which the phone app needs first. */
export async function GET(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  const given = request.headers.get('authorization') ?? '';
  if (!secret || !timingSafeEqual(digest(given), digest('Bearer ' + secret)))
    return Response.json({ error: 'Not allowed.' }, { status: 401 });
  const parts = documentParts();
  if (parts)
    await sweepObjects(parts).catch(() => console.error('Stored documents wait to be deleted.'));
  try {
    return Response.json(await withDatabase((sql) => dispatchAlerts(sql, sendPushes)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Unknown error');
    return Response.json({ error: 'Some reminders wait for the next run.' }, { status: 500 });
  }
}

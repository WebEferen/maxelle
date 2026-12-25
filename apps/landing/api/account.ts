import { accountExists, removeAccount } from '../../../packages/sync/service.ts';
import { billingState, settingsFrom } from '../server/billing.ts';
import { eraseComputer } from '../server/computer.ts';
import { deleteAccount } from '../server/deletion.ts';
import { sweepObjects } from '../server/documents.ts';
import { endpoint, signedIn, withDatabase } from '../server/http.ts';
import { eraseMeetings } from '../server/meeting.ts';
import { withMetering } from '../server/metering.ts';
import { planFor } from '../server/plan.ts';
import {
  computerParts,
  documentParts,
  gatewayKey,
  meetingParts,
  workerParts,
} from '../server/service.ts';
import { eraseWorker, workerView } from '../server/worker.ts';

export const GET = endpoint(
  async (sql, user) => {
    const account = await accountExists(sql, user);
    const plan = await planFor(sql, user);
    // Sign-in and syncing must keep working when Stripe does not answer.
    const billing = await billingState(settingsFrom(), sql, user).catch(() => undefined);
    const works = workerParts();
    return {
      ...account,
      id: user,
      ...(plan ? { plan } : {}),
      ...(works ? { work: await workerView(sql, works.key, user) } : {}),
      ...(billing
        ? { billing: await withMetering(sql, user, plan, billing, { modelsKey: !!gatewayKey() }) }
        : {}),
    };
  },
  { worker: true },
);

async function eraseOwnComputer(user: string): Promise<void> {
  const computer = computerParts();
  if (computer) await eraseComputer(computer, user);
  const works = workerParts();
  if (works) await eraseWorker(works, user);
}

/** A failure leaves the objects in the list for the next run. */
async function removeDocuments(): Promise<void> {
  const parts = documentParts();
  if (parts)
    await sweepObjects(parts).catch(() => console.error('Stored documents wait to be deleted.'));
}

const eraseCopy = signedIn(async (user) => {
  // The computer goes first, so a failure leaves the account to try again with.
  await eraseOwnComputer(user);
  const removed = await withDatabase((sql) => removeAccount(sql, user));
  await removeDocuments();
  return removed;
});
const eraseEverything = signedIn(async (user) => {
  const removed = await withDatabase((sql) =>
    deleteAccount(sql, user, {
      async charging() {
        const billing = await billingState(settingsFrom(), sql, user);
        return billing.subscribed && !billing.endsAt;
      },
      computer: async () => {
        await eraseMeetings(meetingParts(), user);
        await eraseOwnComputer(user);
      },
      supabaseSecret: process.env.SUPABASE_SECRET_KEY,
    }),
  );
  await removeDocuments();
  return removed;
});

/** `?everything=1` deletes the account too. Without it only the synced copy goes. */
export const DELETE = (request: Request): Promise<Response> =>
  new URL(request.url).searchParams.get('everything') === '1'
    ? eraseEverything(request)
    : eraseCopy(request);

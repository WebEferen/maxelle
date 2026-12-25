import { ServiceError } from '../../../packages/sync/service.ts';
import { signedIn } from '../server/http.ts';
import { workerParts } from '../server/service.ts';
import { worker } from '../server/worker.ts';

export const POST = signedIn(
  (user, body, byWorker) => {
    const parts = workerParts();
    if (!parts) throw new ServiceError(503, 'Working in the cloud is not available yet.');
    const step = (body as { step?: unknown } | null)?.step;
    // It says that it still works or that it is done, and can change nothing about itself.
    if (byWorker !== (step === 'using' || step === 'rest'))
      throw new ServiceError(403, 'This is not allowed.');
    return worker(parts, user, body);
  },
  { worker: true },
);

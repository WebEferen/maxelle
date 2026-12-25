import { documents } from '../server/documents.ts';
import { signedIn } from '../server/http.ts';
import { documentParts } from '../server/service.ts';
import { ServiceError } from '../../../packages/sync/service.ts';

export const POST = signedIn(
  (user, body) => {
    const parts = documentParts();
    if (!parts) throw new ServiceError(503, 'Syncing documents is not available yet.');
    return documents(parts, user, body);
  },
  { worker: true },
);

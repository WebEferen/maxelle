import { streamed } from '../server/http.ts';
import { modelChat } from '../server/models.ts';
import { modelParts } from '../server/service.ts';

export const POST = streamed((user, body, left) => modelChat(modelParts(), user, body, left), {
  worker: true,
});

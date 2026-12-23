import type { AssistantDriver } from './contract.js';

/** https://docs.openclaw.ai/gateway/openai-http-api */
export const openclaw: AssistantDriver = {
  id: 'openclaw',
  session: (id) => ({ body: { user: id } }),
};

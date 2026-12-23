import type { AssistantDriver } from './contract.js';

/** https://hermes-agent.nousresearch.com/docs/user-guide/features/api-server */
export const hermes: AssistantDriver = {
  id: 'hermes',
  session: (id) => ({ headers: { 'X-Hermes-Session-Id': id } }),
};

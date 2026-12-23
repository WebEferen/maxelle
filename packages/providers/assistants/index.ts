import type { AssistantDriver } from './contract.js';
import { hermes } from './hermes.js';
import { openclaw } from './openclaw.js';

export const assistantDrivers: readonly AssistantDriver[] = [hermes, openclaw];

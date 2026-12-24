/** Workspaces the tests start from, built with the functions of the app. */
import { createWorkspace, type Workspace } from '../../../packages/core/index.js';

/** Someone who has set the app up and uses OpenAI with their own key. */
export function ready(): Workspace {
  const workspace = createWorkspace();
  workspace.profile = { name: 'Sam', about: '' };
  workspace.settings = { provider: 'openai', model: 'gpt-4o-mini', notifications: false };
  return workspace;
}

export const key = 'sk-e2e-not-a-real-key';

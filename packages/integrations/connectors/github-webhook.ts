import type { WebhookDefinition } from '../contracts.js';
import { verifyGitHubWebhook } from '../github-webhook.js';

export default {
  id: 'github-webhook',
  name: 'GitHub webhooks',
  kind: 'github-webhook',
  description: 'Tell your agents about new issues and other events in a repository.',
  requiresToken: false,
  verifyAndNormalize: verifyGitHubWebhook,
} satisfies WebhookDefinition;

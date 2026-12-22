import type { WebhookDefinition } from '../contracts.js';
import { verifyGitHubWebhook } from '../github-webhook.js';

export default {
  id: 'github-webhook',
  name: 'GitHub webhooks',
  kind: 'github-webhook',
  description: 'Receive signed repository events through your HTTPS ingress.',
  requiresToken: false,
  verifyAndNormalize: verifyGitHubWebhook,
} satisfies WebhookDefinition;

import { readFile } from 'node:fs/promises';
import { beginWork, vercelBoxes, workerSetup } from './boxes.ts';
import type { ComputerParts } from './computer.ts';
import type { DocumentParts } from './documents.ts';
import type { MeetingParts } from './meeting.ts';
import { recall } from './recall.ts';
import { supabaseStore } from './storage.ts';
import { withDatabase } from './http.ts';
import { limitsFrom, type ModelParts } from './models.ts';
import { planFor } from './plan.ts';
import type { WorkerParts } from './worker.ts';
import { voiceLimits, type VoiceParts } from './voice.ts';
import { cloud } from '../../../packages/sync/cloud.ts';
import { ServiceError } from '../../../packages/sync/service.ts';

/** The cloud computer as this deployment has it, or nothing when it is not set up. */
export function computerParts(): ComputerParts | undefined {
  const key = process.env.COMPUTER_SECRET;
  if (!key || key.length < 32) return undefined;
  return {
    database: withDatabase,
    plan: (user) => withDatabase((sql) => planFor(sql, user)).catch(() => undefined),
    key,
    boxes: vercelBoxes({
      program: () => readFile(new URL('../computer/program.mjs', import.meta.url)),
      snapshot: process.env.COMPUTER_SNAPSHOT,
    }),
  };
}

export function requireComputer(): ComputerParts {
  const parts = computerParts();
  if (!parts) throw new ServiceError(503, 'The cloud computer is not available yet.');
  return parts;
}

/** Closed until the deployment says otherwise, as it needs its own program and table. */
export function workerParts(): WorkerParts | undefined {
  const parts = process.env.WORKER_OPEN === '1' ? computerParts() : undefined;
  if (!parts) return undefined;
  return {
    ...parts,
    kind: 'worker',
    begin: beginWork,
    boxes: vercelBoxes({
      ...workerSetup,
      program: () => readFile(new URL('../computer/worker.tgz', import.meta.url)),
      snapshot: process.env.WORKER_SNAPSHOT,
      tags: { purpose: 'worker' },
    }),
  };
}

type RequestContext = {
  get?(): {
    waitUntil?(work: Promise<unknown>): void;
    headers?: Record<string, string | undefined>;
  };
};
const requestContext = () =>
  (globalThis as unknown as Record<symbol, RequestContext | undefined>)[
    Symbol.for('@vercel/request-context')
  ]?.get?.();

/**
 * What the AI Gateway knows us by. On Vercel every request brings a short-lived token of the
 * project, so there is no key to keep. This is what `@vercel/oidc` reads, without the package.
 */
export const gatewayKey = (): string | undefined =>
  process.env.AI_GATEWAY_API_KEY ||
  requestContext()?.headers?.['x-vercel-oidc-token'] ||
  process.env.VERCEL_OIDC_TOKEN ||
  undefined;

/** What `waitUntil` of `@vercel/functions` does, without the package. */
const waitUntil = (work: Promise<unknown>): void => requestContext()?.waitUntil?.(work);

export function modelParts(): ModelParts {
  return {
    key: gatewayKey(),
    database: withDatabase,
    plan: (user) => withDatabase((sql) => planFor(sql, user)).catch(() => undefined),
    limits: limitsFrom(),
    keep: waitUntil,
  };
}

export function voiceParts(): VoiceParts {
  return {
    key: process.env.GEMINI_API_KEY,
    database: withDatabase,
    plan: (user) => withDatabase((sql) => planFor(sql, user)).catch(() => undefined),
    limits: voiceLimits(),
  };
}

export function meetingParts(): MeetingParts {
  const key = process.env.RECALL_API_KEY;
  return {
    recall: key ? recall(key) : undefined,
    secret: process.env.RECALL_WEBHOOK_SECRET ?? '',
    hook: cloud.origin + '/api/meeting-hook',
    database: withDatabase,
    plan: (user) => withDatabase((sql) => planFor(sql, user)).catch(() => undefined),
  };
}

/** Synced documents as this deployment has them, or nothing without the secret key. */
export function documentParts(): DocumentParts | undefined {
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (!secret) return undefined;
  return {
    database: withDatabase,
    plan: (user) => withDatabase((sql) => planFor(sql, user)),
    store: supabaseStore(secret),
  };
}

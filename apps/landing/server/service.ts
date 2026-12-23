import { readFile } from 'node:fs/promises';
import { vercelBoxes } from './boxes.ts';
import type { ComputerParts } from './computer.ts';
import { withDatabase } from './http.ts';
import { limitsFrom, type ModelParts } from './models.ts';
import { planFor } from './plan.ts';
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

type RequestContext = { get?(): { waitUntil?(work: Promise<unknown>): void } };

/** What `waitUntil` of `@vercel/functions` does, without the package. */
const waitUntil = (work: Promise<unknown>): void =>
  (globalThis as unknown as Record<symbol, RequestContext | undefined>)[
    Symbol.for('@vercel/request-context')
  ]
    ?.get?.()
    .waitUntil?.(work);

export function modelParts(): ModelParts {
  return {
    key: process.env.GEMINI_API_KEY,
    database: withDatabase,
    plan: (user) => withDatabase((sql) => planFor(sql, user)).catch(() => undefined),
    limits: limitsFrom(),
    keep: waitUntil,
  };
}

import { readFile } from 'node:fs/promises';
import { vercelBoxes } from './boxes.ts';
import type { ComputerParts } from './computer.ts';
import type { DocumentParts } from './documents.ts';
import { supabaseStore } from './storage.ts';
import { withDatabase } from './http.ts';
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

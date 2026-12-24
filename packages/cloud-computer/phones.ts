// Which phones may see this computer. Only the person's own computers say so; the service that
// starts the sandbox is never told anything a phone could be let in with.
import { readFileSync, writeFileSync } from 'node:fs';
import { decodeLiveRequest, liveSigned } from '../core/live.js';
import { isObject } from '../integrations/contracts.js';
import type { Refusal } from './protocol.js';

/** How long a phone stays out after the person stopped it. */
export const stoppedMs = 10 * 60_000;
const mostComputers = 20;
const mostKeys = 20;

/** `file` keeps the lists over sessions, readable by the program alone. */
export function createPhones(file?: string) {
  const computers = new Map<string, string[]>();
  const used = new Map<string, number>();
  const stopped = new Map<string, number>();
  try {
    const kept: unknown = JSON.parse(readFileSync(file ?? '', 'utf8'));
    if (isObject(kept))
      for (const [computer, keys] of Object.entries(kept))
        if (Array.isArray(keys)) computers.set(computer, keys.map(String));
  } catch {
    // Nothing was handed over yet.
  }
  const allowed = (key: string) => [...computers.values()].some((keys) => keys.includes(key));
  return {
    allowed,
    set(computer: unknown, keys: unknown): void {
      if (typeof computer !== 'string' || computer.length > 128 || !Array.isArray(keys)) return;
      const valid = keys.filter((key) => typeof key === 'string' && /^[0-9a-f]{64}$/.test(key));
      computers.delete(computer);
      // An empty list is kept too: it says that a computer spoke and allows nobody.
      computers.set(computer, (valid as string[]).slice(0, mostKeys));
      for (const old of [...computers.keys()].slice(0, -mostComputers)) computers.delete(old);
      if (file)
        writeFileSync(file, JSON.stringify(Object.fromEntries(computers)), { mode: 0o600 });
    },
    stop(key: string): void {
      stopped.set(key, Date.now() + stoppedMs);
    },
    /** The key that signed one of these requests, or why the phone stays out. Good once. */
    async admit(requests: unknown): Promise<{ key: string } | { why: Refusal }> {
      if (!computers.size) return { why: 'none' };
      for (const [nonce, until] of used) if (until < Date.now()) used.delete(nonce);
      for (const value of Array.isArray(requests) ? requests.slice(0, mostComputers) : []) {
        const request = decodeLiveRequest(value);
        if (!request) continue;
        for (const key of computers.get(request.computer) ?? []) {
          if (!(await liveSigned(key, request.computer, request))) continue;
          if (used.has(request.nonce)) return { why: 'not-allowed' };
          used.set(request.nonce, Date.parse(request.expires) + 60_000);
          return (stopped.get(key) ?? 0) > Date.now() ? { why: 'stopped' } : { key };
        }
      }
      return { why: 'not-allowed' };
    },
  };
}

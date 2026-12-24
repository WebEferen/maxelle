import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Role } from './protocol.js';

/** A token opens a socket within this time. The connection then lives as long as the session. */
export const tokenMs = 2 * 60_000;

const mac = (secret: string, payload: string) =>
  createHmac('sha256', secret).update(payload).digest('base64url');

export function signToken(secret: string, role: Role, expires: number): string {
  const payload = Buffer.from(JSON.stringify({ r: role, e: expires })).toString('base64url');
  return payload + '.' + mac(secret, payload);
}

export function verifyToken(secret: string, token: string, now = Date.now()): Role | undefined {
  const [payload, given, more] = token.split('.');
  if (!secret || !payload || !given || more !== undefined) return undefined;
  const expected = Buffer.from(mac(secret, payload));
  const actual = Buffer.from(given);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return undefined;
  try {
    const { r, e } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
      r?: unknown;
      e?: unknown;
    };
    if (typeof e !== 'number' || e <= now) return undefined;
    return r === 'agent' || r === 'viewer' || r === 'phone' ? r : undefined;
  } catch {
    return undefined;
  }
}

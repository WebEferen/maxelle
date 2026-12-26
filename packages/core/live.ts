import { macOf, type ApprovalKey } from './decisions.js';
import type { Workspace } from './types.js';

/** What a paired phone may look at. The whole screen is a consent of its own. */
export type LiveScope = 'window' | 'screen';

/** Which phones a computer lets watch, told by marks that only the pair of them can make. */
export interface LiveGrant {
  /** Of the computer. */
  id: string;
  marks: string[];
}

export const liveMark = (secret: string, computer: string) =>
  macOf(secret, 'maxelle/live/' + computer);

/**
 * What the program of the cloud computer checks a phone against. It is derived, so whoever reads
 * it there can neither approve anything nor learn the secret.
 */
export const cloudViewKey = (secret: string, computer: string) =>
  macOf(secret, 'maxelle/cloud-view/' + computer);

/** What one view of this computer is sealed with. Nobody but the pair can make it. */
export const liveViewKey = (secret: string, computer: string, nonce: string) =>
  macOf(secret, ['maxelle/live-view', computer, nonce].join('/'));

export function setLiveGrant(state: Workspace, computer: string, marks: string[]): Workspace {
  const others = (state.live ?? []).filter(({ id }) => id !== computer);
  const before = state.live?.find(({ id }) => id === computer)?.marks ?? [];
  if (JSON.stringify(before) === JSON.stringify(marks)) return state;
  return { ...state, live: marks.length ? [...others, { id: computer, marks }] : others };
}

export async function mayWatch(state: Pick<Workspace, 'live'>, key: ApprovalKey): Promise<boolean> {
  const grant = state.live?.find(({ id }) => id === key.computer.id);
  return !!grant && grant.marks.includes(await liveMark(key.secret, key.computer.id));
}

export function decodeLiveGrants(value: unknown): LiveGrant[] {
  if (!Array.isArray(value)) throw new Error('The live view permissions could not be read.');
  return value.map((entry: Partial<LiveGrant>) => {
    if (
      typeof entry?.id !== 'string' ||
      !Array.isArray(entry.marks) ||
      !entry.marks.every((mark) => typeof mark === 'string')
    )
      throw new Error('The live view permissions could not be read.');
    return { id: entry.id, marks: entry.marks };
  });
}

/** A phone asking to watch. Good for one session, and only for a short while. */
export interface LiveRequest {
  computer: string;
  scope: LiveScope;
  nonce: string;
  expires: string;
  mac: string;
}

export const liveRequestLife = 60_000;
/** The clock of a phone may run a little ahead. */
const skew = 60_000;

const signed = ({ computer, scope, nonce, expires }: Omit<LiveRequest, 'mac'>) =>
  JSON.stringify(['maxelle/live-request', computer, scope, nonce, expires]);

export async function makeLiveRequest(
  { computer, secret }: ApprovalKey,
  scope: LiveScope,
  nonce: string,
  now = new Date(),
): Promise<LiveRequest> {
  const request = {
    computer: computer.id,
    scope,
    nonce,
    expires: new Date(now.getTime() + liveRequestLife).toISOString(),
  };
  return { ...request, mac: await macOf(secret, signed(request)) };
}

export function decodeLiveRequest(value: unknown): LiveRequest | undefined {
  const { computer, scope, nonce, expires, mac } = (value ?? {}) as Partial<LiveRequest>;
  if (
    [computer, nonce, expires, mac].some((field) => typeof field !== 'string' || field.length > 128)
  )
    return undefined;
  if (scope !== 'window' && scope !== 'screen') return undefined;
  return { computer: computer!, scope, nonce: nonce!, expires: expires!, mac: mac! };
}

/** Whether the holder of this secret asked this computer for this, just now. */
export async function liveSigned(
  secret: string,
  computer: string,
  request: LiveRequest,
  now = new Date(),
): Promise<boolean> {
  const left = Date.parse(request.expires) - now.getTime();
  if (request.computer !== computer || !(left > 0 && left <= liveRequestLife + skew)) return false;
  return (await macOf(secret, signed(request))) === request.mac;
}

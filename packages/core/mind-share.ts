import {
  decodeMindRequest,
  readMindSnapshot,
  type MindRequest,
  type MindSnapshot,
} from './mind.js';
import type { Workspace } from './types.js';

/** A correction made on one device for the computer that knows the thing. */
export interface MindAsk {
  id: string;
  /** The computer whose copy it was made on. */
  device: string;
  at: string;
  request: MindRequest;
}

const asksLimit = 50;
const { stringify } = JSON;

/** Puts the latest copy of one computer in place. The same content leaves the old copy alone. */
export function shareMind(state: Workspace, snapshot: MindSnapshot): Workspace {
  const before = state.minds?.find(({ device }) => device.id === snapshot.device.id);
  if (before && stringify({ ...before, at: '' }) === stringify({ ...snapshot, at: '' }))
    return state;
  return {
    ...state,
    minds: [...(state.minds ?? []).filter((entry) => entry !== before), snapshot],
  };
}

/** The newest copy, for a device that learns nothing itself. */
export const latestMind = (state: Workspace): MindSnapshot | undefined =>
  state.minds?.reduce<MindSnapshot | undefined>(
    (best, entry) => (!best || entry.at > best.at ? entry : best),
    undefined,
  );

/** One wish per thing: a later one replaces an earlier one. */
export function askMind(
  state: Workspace,
  device: string,
  request: MindRequest,
  now = new Date(),
): Workspace {
  const others = (state.mindAsks ?? []).filter(
    (ask) => ask.device !== device || ask.request.node !== request.node,
  );
  const ask = { id: crypto.randomUUID(), device, at: now.toISOString(), request };
  return { ...state, mindAsks: [...others, ask].slice(-asksLimit) };
}

export const dropMindAsk = (state: Workspace, id: string): Workspace => ({
  ...state,
  mindAsks: (state.mindAsks ?? []).filter((ask) => ask.id !== id),
});

/** These are copies. One that cannot be read is left out, and the workspace still opens. */
export function decodeMinds(value: unknown): MindSnapshot[] {
  if (!Array.isArray(value)) return [];
  const byDevice = new Map<string, MindSnapshot>();
  for (const entry of value)
    try {
      const mind = readMindSnapshot(entry);
      byDevice.set(mind.device.id, mind);
    } catch {
      // Left out.
    }
  return [...byDevice.values()];
}

export function decodeMindAsks(value: unknown): MindAsk[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-asksLimit).flatMap((entry) => {
    const { id, device, at, request } = (entry ?? {}) as Record<string, unknown>;
    const wish = decodeMindRequest(request);
    return wish &&
      typeof id === 'string' &&
      /^[\w-]{1,64}$/.test(id) &&
      typeof device === 'string' &&
      device.length <= 128 &&
      typeof at === 'string' &&
      !Number.isNaN(Date.parse(at))
      ? [{ id, device, at, request: wish }]
      : [];
  });
}

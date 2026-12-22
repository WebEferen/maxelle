import type { Workspace } from '../core/index.js';
import type { Keys } from './seal.js';
import { assemble, mergeRecord, same, split, type Fields, type Records } from './records.js';

export interface Change {
  id: string;
  /** The version this change was made on. 0 means the record is new. */
  base: number;
  /** Nothing means the record was deleted. */
  sealed: string | null;
}
export interface Incoming {
  id: string;
  seq: number;
  sealed: string | null;
}
export interface SyncAnswer {
  cursor: number;
  changes: Incoming[];
  more: boolean;
  /** Versions of the accepted changes, by record. A missing one was refused as outdated. */
  accepted: Record<string, number>;
}
export interface SyncRequest {
  proof: string;
  cursor: number;
  push: Change[];
}
export type Send = (request: SyncRequest) => Promise<SyncAnswer>;

export interface Known {
  key: string;
  seq: number;
  value: Fields | null;
}
/** What this device last agreed on with the service. */
export interface SyncState {
  cursor: number;
  known: Record<string, Known>;
}
export const freshState = (): SyncState => ({ cursor: 0, known: {} });

export const batchRecords = 200;
export const batchBytes = 2_000_000;
const rounds = 12;

interface Envelope {
  key: string;
  value: Fields;
}
function envelope(value: unknown): Envelope {
  const { key, value: fields } = (value ?? {}) as Partial<Envelope>;
  if (typeof key !== 'string' || typeof fields !== 'object' || !fields)
    throw new Error('A synced record could not be read.');
  return { key, value: fields };
}

const agreed = (state: SyncState): Records =>
  new Map(
    Object.values(state.known).flatMap(({ key, value }) => (value ? [[key, value] as const] : [])),
  );

/**
 * Pulls, merges and pushes until both sides agree. The caller saves the workspace and the state
 * together, and drops both when the workspace changed in the meantime.
 */
export async function synchronize(
  workspace: Workspace,
  before: SyncState,
  keys: Keys,
  send: Send,
): Promise<{ workspace: Workspace; state: SyncState }> {
  const state: SyncState = { cursor: before.cursor, known: { ...before.known } };
  let current = workspace;
  let push: Change[] = [];
  let sent = new Map<string, Known>();
  for (let round = 0; round < rounds; round++) {
    const incoming = new Map<string, Known>();
    let answer = await send({ proof: keys.proof, cursor: state.cursor, push });
    for (const [id, seq] of Object.entries(answer.accepted)) {
      const change = sent.get(id);
      if (change) state.known[id] = { ...change, seq };
    }
    // Links are mended only when every page is here, or a message could look like it lost its room.
    for (;;) {
      for (const { id, seq, sealed } of answer.changes) {
        if ((state.known[id]?.seq ?? 0) >= seq) continue;
        if (sealed === null) {
          const key = state.known[id]?.key;
          if (key) incoming.set(id, { key, seq, value: null });
          continue;
        }
        const { key, value } = envelope(await keys.open(id, sealed));
        incoming.set(id, { key, seq, value });
      }
      state.cursor = answer.cursor;
      if (!answer.more) break;
      answer = await send({ proof: keys.proof, cursor: state.cursor, push: [] });
    }
    if (incoming.size) {
      const records = split(current);
      const old = agreed(state);
      for (const [id, theirs] of incoming) {
        const merged = mergeRecord(
          old.get(theirs.key),
          records.get(theirs.key),
          theirs.value ?? undefined,
        );
        if (merged) records.set(theirs.key, merged);
        else records.delete(theirs.key);
        state.known[id] = theirs;
      }
      const next = assemble(current, records, old);
      if (!same(next, current)) current = next;
    }
    ({ push, sent } = await changes(current, state, keys));
    if (!push.length) return { workspace: current, state };
  }
  throw new Error('Another device keeps changing the same data. Try again in a moment.');
}

async function changes(workspace: Workspace, state: SyncState, keys: Keys) {
  const records = split(workspace);
  const ids = new Map(Object.entries(state.known).map(([id, { key }]) => [key, id]));
  const push: Change[] = [];
  const sent = new Map<string, Known>();
  let bytes = 0;
  const add = (id: string, key: string, value: Fields | null, sealed: string | null) => {
    push.push({ id, base: state.known[id]?.seq ?? 0, sealed });
    sent.set(id, { key, seq: 0, value });
    bytes += sealed?.length ?? 0;
  };
  const full = () => push.length >= batchRecords || bytes >= batchBytes;
  for (const [key, value] of records) {
    if (full()) return { push, sent };
    const id = ids.get(key) ?? (await keys.name(key));
    if (same(state.known[id]?.value, value)) continue;
    add(id, key, value, await keys.seal(id, { key, value }));
  }
  for (const [id, { key, value }] of Object.entries(state.known)) {
    if (full()) break;
    if (value && !records.has(key)) add(id, key, null, null);
  }
  return { push, sent };
}

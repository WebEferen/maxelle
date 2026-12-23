import type { Workspace } from '../core/index.js';
import type { Keys } from './seal.js';
import {
  assemble,
  choicesKey,
  format,
  mergeChoices,
  mergeRecord,
  same,
  split,
  understood,
  type Fields,
  type Records,
} from './records.js';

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
  /** Whose API keys were exchanged so far. */
  vault?: string[];
  /** Which kinds of records this device could read so far. */
  format?: number;
}
/** The API keys this device holds, for the providers it can use. */
export interface Vault {
  names: string[];
  values: Record<string, string>;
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

/** The state is kept next to the workspace, so it holds a mark of an API key and never the key. */
const vaultKey = 'key:';
const markOf = async (keys: Keys, value: string): Promise<Fields> => ({
  mark: await keys.name('mark:' + value),
});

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
  /** Nothing means that API keys stay out of it. */
  vault?: Vault,
): Promise<{ workspace: Workspace; state: SyncState; vault: Record<string, string> }> {
  const names = [...(vault?.names ?? [])].sort();
  const mine = (key: string) => names.includes(key.slice(vaultKey.length));
  // What was left out before is only found by reading everything again.
  const fresh = before.format !== format || names.some((name) => !before.vault?.includes(name));
  const state: SyncState = {
    cursor: fresh ? 0 : before.cursor,
    known: Object.fromEntries(
      Object.entries(before.known).filter(([, { key }]) => !key.startsWith(vaultKey) || mine(key)),
    ),
    vault: names,
    format,
  };
  // Only a new device reads from the start, so first make sure the copy was not erased meanwhile.
  if (fresh && before.cursor) await send({ proof: keys.proof, cursor: before.cursor, push: [] });
  const values: Record<string, string> = { ...vault?.values };
  /** The same rules as for other records: the first copy stays, and a new key beats a removal. */
  const receive = async (id: string, key: string, seq: number, value: Fields | null) => {
    if (!mine(key)) return;
    const name = key.slice(vaultKey.length);
    const ours = values[name];
    const untouched = same(
      state.known[id]?.value ?? null,
      ours === undefined ? null : await markOf(keys, ours),
    );
    if (typeof value?.value === 'string') values[name] = value.value;
    else if (untouched) delete values[name];
    state.known[id] = {
      key,
      seq,
      value: typeof value?.value === 'string' ? await markOf(keys, value.value) : null,
    };
  };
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
          if (key?.startsWith(vaultKey)) await receive(id, key, seq, null);
          else if (key) incoming.set(id, { key, seq, value: null });
          // Deleted before this device joined. A record it still holds goes on top of this version.
          else state.known[id] = { key: '', seq, value: null };
          continue;
        }
        const { key, value } = envelope(await keys.open(id, sealed));
        if (key.startsWith(vaultKey)) await receive(id, key, seq, value);
        else if (understood(key)) incoming.set(id, { key, seq, value });
      }
      state.cursor = answer.cursor;
      if (!answer.more) break;
      answer = await send({ proof: keys.proof, cursor: state.cursor, push: [] });
    }
    if (incoming.size) {
      const records = split(current);
      const old = agreed(state);
      for (const [id, theirs] of incoming) {
        const merge = theirs.key === choicesKey ? mergeChoices : mergeRecord;
        const merged = merge(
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
    ({ push, sent } = await changes(current, state, keys, values));
    if (!push.length) return { workspace: current, state, vault: values };
  }
  throw new Error('Another device keeps changing the same data. Try again in a moment.');
}

async function changes(
  workspace: Workspace,
  state: SyncState,
  keys: Keys,
  values: Record<string, string>,
) {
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
  for (const [name, value] of Object.entries(values)) {
    if (full()) return { push, sent };
    const key = vaultKey + name;
    const id = ids.get(key) ?? (await keys.name(key));
    const mark = await markOf(keys, value);
    if (same(state.known[id]?.value, mark)) continue;
    add(id, key, mark, await keys.seal(id, { key, value: { value } }));
  }
  for (const [id, { key, value }] of Object.entries(state.known)) {
    if (full()) break;
    const held = key.startsWith(vaultKey)
      ? Object.hasOwn(values, key.slice(vaultKey.length))
      : records.has(key);
    if (value && !held) add(id, key, null, null);
  }
  return { push, sent };
}

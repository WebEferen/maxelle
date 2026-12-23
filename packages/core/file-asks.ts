import type { Device, Workspace } from './types.js';

/** A file one device wants from the computer that holds it. */
export interface FileAsk {
  /** The id of the file. */
  id: string;
  at: string;
  state: 'waiting' | 'ready' | 'failed';
  /** Set when it is ready: how many sealed parts wait on the service. */
  parts?: number;
  by?: Device;
  error?: string;
}

const limit = 30;
/** Parts are kept for an hour. A bit less, so nobody starts on a file that is about to go. */
const kept = 55 * 60_000;
const fresh = 12 * 60 * 60_000;

const put = (state: Workspace, ask: FileAsk): Workspace => ({
  ...state,
  fileAsks: [...(state.fileAsks ?? []).filter(({ id }) => id !== ask.id), ask].slice(-limit),
});

export const askFile = (state: Workspace, id: string, now = new Date()): Workspace =>
  put(state, { id, at: now.toISOString(), state: 'waiting' });

export const dropFileAsk = (state: Workspace, id: string): Workspace =>
  state.fileAsks?.some((ask) => ask.id === id)
    ? { ...state, fileAsks: state.fileAsks.filter((ask) => ask.id !== id) }
    : state;

/** Says how it went, unless the person stopped waiting. */
export function answerFile(
  state: Workspace,
  id: string,
  by: Device,
  result: { parts: number } | { error: string },
  now = new Date(),
): Workspace {
  if (!state.fileAsks?.some((ask) => ask.id === id && ask.state === 'waiting')) return state;
  return put(state, {
    id,
    at: now.toISOString(),
    by,
    ...('parts' in result
      ? { state: 'ready', parts: result.parts }
      : { state: 'failed', error: result.error.slice(0, 300) }),
  });
}

/** Files somebody waits for. Only one that a message shows can be asked for. */
export function wantedFiles(state: Workspace, now = new Date()): string[] {
  const waiting = (state.fileAsks ?? []).filter(
    (ask) => ask.state === 'waiting' && now.getTime() - Date.parse(ask.at) < fresh,
  );
  if (!waiting.length) return [];
  const shown = new Set(
    state.rooms.flatMap((room) =>
      room.messages.flatMap((message) => (message.files ?? []).map((file) => file.id)),
    ),
  );
  return waiting.flatMap(({ id }) => (shown.has(id) ? [id] : []));
}

export const fileReady = (ask: FileAsk | undefined, now = new Date()): boolean =>
  ask?.state === 'ready' && now.getTime() - Date.parse(ask.at) < kept;

/** One that cannot be read is left out, and the workspace still opens. */
export function decodeFileAsks(value: unknown): FileAsk[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-limit).flatMap((entry): FileAsk[] => {
    const { id, at, state, parts, by, error } = (entry ?? {}) as Record<string, unknown>;
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) return [];
    if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) return [];
    if (state !== 'waiting' && state !== 'ready' && state !== 'failed') return [];
    const count = Number.isInteger(parts) && (parts as number) > 0 && (parts as number) <= 20;
    if (state === 'ready' && !count) return [];
    const device = (by ?? {}) as Record<string, unknown>;
    return [
      {
        id,
        at,
        state,
        ...(count ? { parts: parts as number } : {}),
        ...(typeof device.id === 'string' && typeof device.name === 'string'
          ? { by: { id: device.id.slice(0, 128), name: device.name.slice(0, 80) } }
          : {}),
        ...(typeof error === 'string' ? { error: error.slice(0, 300) } : {}),
      },
    ];
  });
}

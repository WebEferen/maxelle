import type { ControlTarget } from './control.js';

/** What an agent did or thought, in order. An answer is what the person decided on the way. */
export interface WorkItem {
  kind: 'step' | 'thought' | 'answer';
  text: string;
}
/** How a reply came to be. */
export interface MessageWork {
  seconds: number;
  items: WorkItem[];
  /** Set when the agent used the browser or the computer. */
  target?: ControlTarget;
}
export const workLimits = { items: 200, text: 6000, total: 24_000 } as const;

/** Keeps the end of long work, because the outcome is there. Undefined when nothing is known. */
export function workOf(
  items: readonly WorkItem[],
  seconds: number,
  target?: ControlTarget,
): MessageWork | undefined {
  const kept: WorkItem[] = [];
  let room: number = workLimits.total;
  for (const item of items.slice(-workLimits.items).reverse()) {
    const text = item.text.trim().slice(0, workLimits.text);
    if (!text) continue;
    if ((room -= text.length) < 0) break;
    kept.unshift({ kind: item.kind, text });
  }
  if (!kept.length) return undefined;
  return {
    seconds: Math.max(0, Math.round(seconds)),
    items: kept,
    ...(target ? { target } : {}),
  };
}

export function decodeWork(value: unknown): MessageWork | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { seconds, items, target } = value as Record<string, unknown>;
  if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < 0) return undefined;
  if (!Array.isArray(items) || !items.length || items.length > workLimits.items) return undefined;
  if (target !== undefined && target !== 'browser' && target !== 'computer' && target !== 'cloud')
    return undefined;
  const list = decodeItems(items);
  return list.length === items.length
    ? { seconds, items: list, ...(target ? { target } : {}) }
    : undefined;
}
export function decodeItems(value: unknown): WorkItem[] {
  return (Array.isArray(value) ? (value as unknown[]) : []).flatMap((item) => {
    if (typeof item !== 'object' || item === null) return [];
    const { kind, text } = item as Record<string, unknown>;
    if (kind !== 'step' && kind !== 'thought' && kind !== 'answer') return [];
    return typeof text === 'string' && text && text.length <= workLimits.text
      ? [{ kind, text }]
      : [];
  });
}

export function duration(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, seconds)} s`;
  const rest = seconds % 60;
  return `${Math.floor(seconds / 60)} min${rest ? ` ${rest} s` : ''}`;
}

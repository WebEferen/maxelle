/** Styles on parts of a text. The plain words stay in `text`, the runs lie beside them. */
import type { Color, TextItem } from './scene.js';

export interface RunStyle {
  bold?: boolean;
  italic?: boolean;
  color?: Color;
  size?: number;
  link?: string;
}
/** A stretch of `text`, from and up to offsets in it. */
export interface Run extends RunStyle {
  start: number;
  end: number;
}
export const mostRuns = 200;
const keys = ['bold', 'italic', 'color', 'size', 'link'] as const;

export const safeLink = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length <= 2000 && /^(?:https?:\/\/|mailto:)\S+$/i.test(value)
    ? value
    : undefined;

const styled = (run: RunStyle) => keys.some((key) => run[key] !== undefined);
const same = (a: RunStyle, b: RunStyle) => keys.every((key) => a[key] === b[key]);

/** Runs that neither overlap nor leave the text, in order. Later ones win where they meet. */
export function tidyRuns(runs: readonly Run[], length: number): Run[] {
  const edges = new Set<number>();
  const inside = runs.flatMap((run) => {
    const start = Math.max(0, Math.min(length, Math.trunc(run.start)));
    const end = Math.max(0, Math.min(length, Math.trunc(run.end)));
    if (!(end > start)) return [];
    edges.add(start).add(end);
    return [{ ...run, start, end }];
  });
  const sorted = [...edges].sort((a, b) => a - b);
  const found: Run[] = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const [start, end] = [sorted[i]!, sorted[i + 1]!];
    const run: Run = { start, end };
    for (const other of inside)
      if (other.start <= start && other.end >= end)
        for (const key of keys)
          if (other[key] !== undefined) Object.assign(run, { [key]: other[key] });
    if (!styled(run)) continue;
    const last = found.at(-1);
    if (last && last.end === start && same(last, run)) last.end = end;
    else if (found.length < mostRuns) found.push(run);
  }
  return found;
}

export function decodeRuns(
  value: unknown,
  length: number,
  color: (value: unknown) => Color | undefined,
): Run[] {
  if (!Array.isArray(value)) return [];
  const runs = value.slice(0, mostRuns * 2).flatMap((raw): Run[] => {
    if (typeof raw !== 'object' || raw === null) return [];
    const { start, end, bold, italic, size, link, ...rest } = raw as Record<string, unknown>;
    if (!Number.isFinite(start) || !Number.isFinite(end)) return [];
    const run: Run = { start: start as number, end: end as number };
    if (typeof bold === 'boolean') run.bold = bold;
    if (typeof italic === 'boolean') run.italic = italic;
    const painted = color(rest.color);
    if (painted) run.color = painted;
    if (typeof size === 'number' && Number.isFinite(size))
      run.size = Math.min(800, Math.max(4, Math.round(size * 100) / 100));
    const address = safeLink(link);
    if (address) run.link = address;
    return [run];
  });
  return tidyRuns(runs, length);
}

/** The runs after the words changed: what was typed takes the style of where it was typed. */
export function spliceRuns(before: string, after: string, runs: readonly Run[] = []): Run[] {
  const most = Math.min(before.length, after.length);
  let start = 0;
  while (start < most && before[start] === after[start]) start++;
  let tail = 0;
  while (tail < most - start && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  const end = before.length - tail;
  const added = after.length - tail - start;
  const shift = added - (end - start);
  return tidyRuns(
    runs.map((run) => ({
      ...run,
      // Typing at the end of a styled stretch goes on in its style, at its start it does not.
      start: run.start < start ? run.start : run.start >= end ? run.start + shift : start + added,
      end:
        run.end < start
          ? run.end
          : run.end >= end
            ? run.end + shift
            : run.start < start
              ? start + added
              : start,
    })),
    after.length,
  );
}

/** Gives a stretch a style. A value of undefined takes that style away again. */
export function styleRuns(
  runs: readonly Run[] = [],
  start: number,
  end: number,
  style: { [K in keyof RunStyle]?: RunStyle[K] | undefined },
  length: number,
): Run[] {
  const cut: Run[] = [];
  for (const run of runs) {
    if (run.start < start) cut.push({ ...run, end: Math.min(run.end, start) });
    if (run.end > end) cut.push({ ...run, start: Math.max(run.start, end) });
  }
  const edges = [start, end];
  for (const run of runs)
    for (const at of [run.start, run.end]) if (at > start && at < end) edges.push(at);
  edges.sort((a, b) => a - b);
  for (let i = 0; i + 1 < edges.length; i++) {
    const [a, b] = [edges[i]!, edges[i + 1]!];
    const old = runs.find((run) => run.start <= a && run.end >= b);
    const next: Run = { ...old, start: a, end: b };
    for (const key of keys)
      if (key in style) {
        if (style[key] === undefined) delete next[key];
        else Object.assign(next, { [key]: style[key] });
      }
    cut.push(next);
  }
  return tidyRuns(cut, length);
}

/** Whether every letter of the stretch is bold, or italic. */
export function allHave(
  item: TextItem,
  start: number,
  end: number,
  key: 'bold' | 'italic',
): boolean {
  let at = start;
  for (const run of item.runs ?? []) {
    if (run.end <= at || run.start >= end) continue;
    if (run.start > at && !item[key]) return false;
    if (!(run[key] ?? item[key])) return false;
    at = run.end;
  }
  return at >= end || item[key];
}

/** A change of the whole text takes that style away from its parts. */
export const withoutStyle = (runs: readonly Run[], keysGone: readonly string[]): Run[] =>
  runs.map((run) => {
    const next = { ...run };
    for (const key of keys) if (keysGone.includes(key)) delete next[key];
    return next;
  });

/**
 * The compact form agents write: **bold**, *italic*, [words](https://…) and
 * [words]{accent size=40}. A backslash keeps a sign as it is.
 */
export function parseMarks(source: string): { text: string; runs: Run[] } {
  const runs: Run[] = [];
  let text = '';
  const read = (part: string, depth: number) => {
    const open: { bold?: number; italic?: number } = {};
    for (let i = 0; i < part.length; i++) {
      const sign = part[i]!;
      if (sign === '\\' && /[*[\]{}()\\]/.test(part[i + 1] ?? '')) {
        text += part[++i];
        continue;
      }
      if (sign === '*') {
        const double = part[i + 1] === '*';
        const key = double ? 'bold' : 'italic';
        const width = double ? 2 : 1;
        const from = open[key];
        if (from !== undefined && !/\s/.test(part[i - 1] ?? ' ')) {
          runs.push({ start: from, end: text.length, [key]: true });
          delete open[key];
          i += width - 1;
          continue;
        }
        const closer = double ? /[^\s\\]\*\*/ : /[^\s*\\]\*(?!\*)/;
        if (
          from === undefined &&
          !/[\p{L}\p{N}*]/u.test(part[i - 1] ?? '') &&
          /[^\s*]/.test(part[i + width] ?? '') &&
          closer.test(part.slice(i + width))
        ) {
          open[key] = text.length;
          i += width - 1;
          continue;
        }
        text += part.slice(i, i + width);
        i += width - 1;
        continue;
      }
      if (sign === '[' && depth < 3) {
        const found = /^\[((?:\\.|[^\]\\])*)\](?:\(([^()\s]*)\)|\{([^{}]*)\})/.exec(part.slice(i));
        if (found) {
          const [whole, inner = '', link, about] = found;
          const start = text.length;
          read(inner, depth + 1);
          const run: Run = { start, end: text.length };
          const address = safeLink(link);
          if (address) run.link = address;
          for (const word of about?.split(/[\s,]+/) ?? []) {
            const [name, value] = word.split('=');
            if (name === 'size' && Number(value) >= 4) run.size = Math.min(800, Number(value));
            else if (name === 'color' && value) run.color = value;
            else if (name === 'bold' || name === 'italic') run[name] = true;
            else if (name && !value) run.color = name;
          }
          runs.push(run);
          i += whole.length - 1;
          continue;
        }
      }
      text += sign;
    }
  };
  read(source, 0);
  return { text, runs: tidyRuns(runs, text.length) };
}

/** The compact form of a styled text, which parseMarks reads back. */
export function toMarks(text: string, runs: readonly Run[] = []): string {
  const escape = (value: string) => value.replace(/[*[\\]/g, '\\$&');
  let out = '';
  let at = 0;
  for (const run of runs) {
    out += escape(text.slice(at, run.start));
    at = run.end;
    const inner = text.slice(run.start, run.end);
    // The signs hug the words, spaces stay outside them.
    const [, lead = '', words = '', trail = ''] = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner) ?? [];
    if (!words) {
      out += inner;
      continue;
    }
    let marked = escape(words);
    if (run.italic) marked = `*${marked}*`;
    if (run.bold) marked = `**${marked}**`;
    const about = [
      ...(run.color ? [`color=${run.color}`] : []),
      ...(run.size ? [`size=${run.size}`] : []),
    ].join(' ');
    if (about) marked = `[${marked}]{${about}}`;
    if (run.link) marked = `[${marked}](${run.link})`;
    out += lead + marked + trail;
  }
  return out + escape(text.slice(at));
}

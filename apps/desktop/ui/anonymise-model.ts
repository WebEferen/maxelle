/** Asks the model on this computer about a document, a part at a time. */
import type { ModelSpan } from '@maxelle/core';

/** Small enough that one request ends well before the app stops waiting for it. */
const partLetters = 20_000;
const partTexts = 4000;

type Request = (
  method: 'GET' | 'POST',
  path: string,
  body?: Record<string, unknown>,
) => Promise<unknown>;

interface Piece {
  unit: number;
  from: number;
  text: string;
}

/**
 * The spans of every unit, or nothing when the model is not on this computer. `progress` gets
 * the share already read and answers whether to go on.
 */
export async function modelSpans(
  request: Request,
  units: readonly { text: string }[],
  progress: (done: number) => boolean,
): Promise<ModelSpan[][] | undefined> {
  const state = (await request('GET', '/v1/local/models').catch(() => undefined)) as
    | { models?: { id: string; state: string }[] }
    | undefined;
  if (state?.models?.find(({ id }) => id === 'privacy')?.state !== 'ready') return undefined;
  const parts: Piece[][] = [[]];
  let letters = 0;
  let total = 0;
  for (const [unit, { text }] of units.entries())
    for (let from = 0; from < text.length; from += partLetters) {
      const piece = { unit, from, text: text.slice(from, from + partLetters) };
      const part = parts.at(-1)!;
      if (part.length && (letters + piece.text.length > partLetters || part.length >= partTexts)) {
        parts.push([piece]);
        letters = 0;
      } else part.push(piece);
      letters += piece.text.length;
      total += piece.text.length;
    }
  const spans: ModelSpan[][] = units.map(() => []);
  let done = 0;
  for (const [index, part] of parts.entries()) {
    if (!part.length) continue;
    if (!progress(done / total)) return undefined;
    const { found } = (await request('POST', '/v1/local/privacy', {
      texts: part.map(({ text }) => text),
      more: index < parts.length - 1,
    })) as { found: ModelSpan[][] };
    for (const [at, { unit, from, text }] of part.entries()) {
      done += text.length;
      for (const { start, end, label } of found[at] ?? [])
        spans[unit]!.push({ start: from + start, end: from + end, label });
    }
  }
  return spans;
}

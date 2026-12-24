/** Turns text into the tokens of the model and its answer back into places in the text. */

export interface Token {
  id: number;
  start: number;
  end: number;
}
export interface Span {
  start: number;
  end: number;
  label: string;
}
export interface Vocabulary {
  vocab: Readonly<Record<string, number>>;
  merges: readonly (readonly [string, string] | string)[];
}

/** Byte pair encoding over words that keep the space before them, as ▁. */
export function createTokenizer({ vocab, merges }: Vocabulary) {
  const rank = new Map<string, number>();
  merges.forEach((pair, index) =>
    rank.set(typeof pair === 'string' ? pair : pair.join(' '), index),
  );
  const cache = new Map<string, string[]>();
  function pieces(word: string): string[] {
    const known = cache.get(word);
    if (known) return known;
    const parts = [...word];
    for (;;) {
      let best = Infinity;
      let at = -1;
      for (let index = 0; index + 1 < parts.length; index++) {
        const found = rank.get(parts[index] + ' ' + parts[index + 1]);
        if (found !== undefined && found < best) [best, at] = [found, index];
      }
      if (at < 0) break;
      parts.splice(at, 2, parts[at]! + parts[at + 1]!);
    }
    if (cache.size < 50_000) cache.set(word, parts);
    return parts;
  }
  const byte = (value: number) =>
    vocab['<0x' + value.toString(16).toUpperCase().padStart(2, '0') + '>'];
  return (text: string): Token[] => {
    const tokens: Token[] = [];
    for (const match of text.matchAll(/ ?[^ ]+| /g)) {
      const spaced = match[0].startsWith(' ');
      let at = match.index;
      for (const [index, piece] of pieces('▁' + match[0].slice(spaced ? 1 : 0)).entries()) {
        const start = at;
        // The ▁ before the first word of a text stands for no letter of it.
        at += piece.length - (index === 0 && !spaced ? 1 : 0);
        const id = vocab[piece];
        const ids = id !== undefined ? [id] : [...Buffer.from(piece)].map((value) => byte(value)!);
        for (const each of ids) tokens.push({ id: each, start, end: at });
      }
    }
    return tokens;
  };
}

/** Pieces of at most `size` tokens which overlap, so a name at an edge is seen whole once. */
export function windows(count: number, size = 510, overlap = 128) {
  const all: { from: number; to: number; keepFrom: number; keepTo: number }[] = [];
  for (let from = 0; from < count; from += size - overlap) {
    const to = Math.min(count, from + size);
    const last = to === count;
    all.push({
      from,
      to,
      keepFrom: from ? from + overlap / 2 : 0,
      keepTo: last ? count : to - overlap / 2,
    });
    if (last) break;
  }
  return all;
}

const typeOf = (label: string) => label.replace(/^[BI]-/, '');
const identifiers = /IDENTIFIER|PAYMENT|IP_ADDRESS/;

/**
 * A word is left alone only when the model is at least this sure that it is nothing. A person
 * reads the list, and a value on it too many costs less than one that is missing.
 */
const sureOfNothing = 0.95;

/**
 * One label for each word, from the mean of what the model says about its tokens. `chances`
 * holds a row of probabilities for every token.
 */
export function spansOf(
  text: string,
  tokens: readonly Token[],
  chances: (index: number) => ArrayLike<number>,
  labels: readonly string[],
): Span[] {
  const spans: Span[] = [];
  let first = 0;
  for (const word of text.matchAll(/[^\s,;|"<>()[\]{}*^]+/g)) {
    const from = word.index;
    const to = from + word[0].length;
    while (first < tokens.length && tokens[first]!.end <= from) first++;
    const sum = new Map<string, number>();
    const begins = new Map<string, number>();
    let count = 0;
    for (let index = first; index < tokens.length && tokens[index]!.start < to; index++) {
      const row = chances(index);
      labels.forEach((label, at) => {
        const type = typeOf(label);
        sum.set(type, (sum.get(type) ?? 0) + row[at]!);
        if (label.startsWith('B-')) begins.set(type, (begins.get(type) ?? 0) + row[at]!);
      });
      count++;
    }
    if (!count) continue;
    if ((sum.get('O') ?? 0) / count >= sureOfNothing) continue;
    sum.delete('O');
    const [label] = [...sum].reduce((best, entry) => (entry[1] > best[1] ? entry : best));
    const lead = /^[^\p{L}\p{N}+]*/u.exec(word[0])![0].length;
    const tail = /[^\p{L}\p{N}]*$/u.exec(word[0])![0].length;
    const start = from + lead;
    const end = to - tail;
    if (end <= start) continue;
    const previous = spans.at(-1);
    const between = previous && text.slice(previous.end, start);
    if (
      previous?.label === label &&
      (begins.get(label) ?? 0) / count < 0.5 &&
      between!.length <= 3 &&
      !between!.includes('\n')
    )
      previous.end = end;
    else spans.push({ start, end, label });
  }
  return spans.filter(({ start, end, label }) => {
    const digits = text.slice(start, end).replace(/\D/g, '').length;
    if (label === 'PHONE_NUMBER') return digits >= 5;
    return !identifiers.test(label) || digits >= 2;
  });
}

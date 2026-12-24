import { fold } from './knowledge.js';

/** What the search needs of a message. It runs on this computer and uses no model. */
export interface Searched {
  text: string;
  createdAt: string;
  role: 'user' | 'assistant';
}
export interface Hit {
  index: number;
  score: number;
}
export interface Found {
  /** The best first. */
  hits: Hit[];
  /** Words of the messages that matched, with their weight, to find the place in a long one. */
  words: ReadonlyMap<string, number>;
  phrases: readonly string[];
  /** Which word of the question each of those words answers. */
  asked: ReadonlyMap<string, number>;
}

const stopWords = new Set(
  (
    'the and for are was were you your our with that this what when where which who how did does ' +
    'have has had can could would should about from they them his her its into not but any all ' +
    'please tell said say we is it of to in on at be an as or if so do my me us ' +
    'co jak czy kto kiedy gdzie ktory ktora ktore jaki jaka jakie ile na do od po za ze nie tak to ' +
    'ten ta te tym tego jest byl byla bylo byly sa sie mi mnie nam nas my wy on ona oni dla przy ' +
    'bez lub albo ale oraz juz tylko jeszcze prosze powiedz mowilismy napisz chat czat czacie'
  ).split(' '),
);

/** Endings of Polish and English words, without accents. */
const endings = new Set(
  (
    ' a e i o u y ow om em ie ia ej ym im ami ach mi ji ja je ii io iu ka ki ke ce cie dzie rze ' +
    'le ego emu ymi imi s es ed d r er ers ing ly ies ion ions'
  ).split(' '),
);

export function sameWord(asked: string, word: string): boolean {
  const short = Math.min(asked.length, word.length);
  let same = 0;
  while (same < short && asked[same] === word[same]) same++;
  if (same < 3) return false;
  const one = asked.slice(same);
  const other = word.slice(same);
  if (endings.has(one) && endings.has(other)) return true;
  // A longer common start tolerates a longer or an irregular ending.
  return (
    same >= 4 && same >= short - 2 && Math.max(one.length, other.length) <= (same >= 5 ? 5 : 3)
  );
}

// Groups of thousands ("4 200", "4,200") are one number.
const token = /\p{N}{1,3}(?:[ \u00a0\u202f,]\p{N}{3}(?!\p{N}))+|[\p{L}\p{N}\p{M}]+/gu;
const compound = /\p{N}+(?:[.,:/-]\p{N}+)+/gu;
const hasDigit = /\p{N}/u;
const bare = (word: string) => (hasDigit.test(word) ? word.replace(/[ \u00a0\u202f,]/g, '') : word);
function wordsOf(folded: string): string[] {
  const words: string[] = grouped.test(folded)
    ? (folded.match(token) ?? []).map(bare)
    : (folded.match(plainToken) ?? []);
  for (const number of folded.match(compound) ?? []) words.push(number.replaceAll(',', '.'));
  return words;
}

// fold() over a whole message is most of the time of indexing, and only a few characters need it.
const runs = new Map<string, string>();
const foldedRun = (run: string) => {
  let folded = runs.get(run);
  if (folded === undefined) {
    if (runs.size > 5000) runs.clear();
    runs.set(run, (folded = fold(run)));
  }
  return folded;
};
const quickFold = (text: string) => text.toLowerCase().replace(/[^\0-\x7f]+/g, foldedRun);
const grouped = /\d[ \u00a0\u202f,]\d{3}/;
const plainToken = /[\p{L}\p{N}]+/gu;

interface Indexed {
  folded: string;
  counts: Map<string, number>;
  length: number;
}
// Messages are never changed in place, so the object is the key and nothing goes stale.
const indexed = new WeakMap<Searched, Indexed>();
export function indexOf(message: Searched): Indexed {
  let entry = indexed.get(message);
  if (!entry) {
    const folded = quickFold(message.text);
    const words = wordsOf(folded);
    const counts = new Map<string, number>();
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    indexed.set(message, (entry = { folded, counts, length: words.length }));
  }
  return entry;
}

const months = [
  'stycz|januar',
  'lut|februar',
  'marz?c|march',
  'kwie|april',
  'maj|may',
  'czerw|june',
  'lip|july',
  'sierp|august',
  'wrze|septemb',
  'pazdz|octob',
  'listop|novemb',
  'grud|decemb',
];
const two = (value: number) => String(value).padStart(2, '0');

/** The days a question names, as the ends of an ISO date: "-03-12" or "2026-03-12". */
function daysIn(folded: string): string[] {
  const days: string[] = [];
  const add = (day: number, month: number, year = '') => {
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12)
      days.push(`${year}-${two(month)}-${two(day)}`);
  };
  for (const [, year, month, day] of folded.matchAll(/(?<!\d)(\d{4})-(\d\d)-(\d\d)(?!\d)/g))
    add(Number(day), Number(month), year);
  for (const [, day, month, year] of folded.matchAll(
    /(?<![\d.])(\d{1,2})\.(\d\d)(?:\.(\d{4}))?(?!\.?\d)/g,
  ))
    add(Number(day), Number(month), year);
  months.forEach((names, month) => {
    const named = new RegExp(
      `(?<![\\p{L}\\d])(\\d{1,2}) (?:${names})\\p{L}*|(?<!\\p{L})(?:${names})\\p{L}* (\\d{1,2})(?!\\d)`,
      'gu',
    );
    for (const [, before, after] of folded.matchAll(named)) add(Number(before ?? after), month + 1);
  });
  return days;
}

interface Term {
  word: string;
  weight: number;
}
const wholeDate = /(?<!\d)(?:\d{4}-\d\d-\d\d|\d{1,2}\.\d\d\.\d{4})(?!\d)/g;
function termsOf(query: string): Term[] {
  const terms = new Map<string, number>();
  // A capital inside a sentence is most likely a name.
  const names = new Set(
    [...query.matchAll(/(?<=[\p{L}\p{N},;] )\p{Lu}[\p{L}\p{M}]+/gu)].map(([name]) => fold(name)),
  );
  // A whole date is looked for as a day, not as three numbers.
  for (const word of wordsOf(fold(query).replace(wholeDate, ' '))) {
    const number = hasDigit.test(word);
    if (!number && (word.length < 2 || stopWords.has(word))) continue;
    terms.set(word, number ? 2 : names.has(word) ? 1.5 : 1);
  }
  return [...terms].slice(0, 24).map(([word, weight]) => ({ word, weight }));
}

const quoted = /["„“”«»]([^"„“”«»]{3,200})["„“”«»]/g;

/** BM25 over messages, with quoted phrases and named days on top. */
export function searchMessages(messages: readonly Searched[], query: string): Found {
  const terms = termsOf(query);
  const phrases = [...query.matchAll(quoted)].map(([, phrase = '']) =>
    fold(phrase).replace(/\s+/g, ' ').trim(),
  );
  const days = daysIn(fold(query));
  const words = new Map<string, number>();
  const asked = new Map<string, number>();
  if (!terms.length && !phrases.length && !days.length) return { hits: [], words, phrases, asked };

  // Which term each word of the messages answers to. An exact word counts more than a form of it.
  const matched = new Map<string, { term: number; worth: number } | null>();
  const match = (word: string) => {
    let known = matched.get(word);
    if (known === undefined) {
      let term = terms.findIndex((entry) => entry.word === word);
      let worth = 1;
      if (term < 0 && !hasDigit.test(word)) {
        term = terms.findIndex((entry) => !hasDigit.test(entry.word) && sameWord(entry.word, word));
        worth = 0.7;
      }
      known = term < 0 ? null : { term, worth };
      matched.set(word, known);
      if (known) {
        words.set(word, terms[term]!.weight * worth);
        asked.set(word, term);
      }
    }
    return known;
  };

  const found = terms.map(() => 0);
  let total = 0;
  const rows = messages.map((message) => {
    const { counts, length, folded } = indexOf(message);
    total += length;
    let counted: Map<number, number> | undefined;
    for (const [word, count] of counts) {
      const hit = match(word);
      if (!hit) continue;
      counted ??= new Map();
      counted.set(hit.term, (counted.get(hit.term) ?? 0) + count * hit.worth);
    }
    for (const term of counted?.keys() ?? []) found[term]!++;
    // A phrase may go across a line break.
    const spaced = phrases.length ? folded.replace(/\s+/g, ' ') : '';
    const holds = phrases.filter((phrase) => spaced.includes(phrase)).length;
    return { counted, length, holds };
  });

  const average = total / (messages.length || 1) || 1;
  const rarity = found.map((count) =>
    Math.log(1 + (messages.length - count + 0.5) / (count + 0.5)),
  );
  const hits: Hit[] = [];
  rows.forEach(({ counted, length, holds }, index) => {
    let score = holds * 20;
    for (const [term, count] of counted ?? [])
      score +=
        (terms[term]!.weight * rarity[term]! * count * 2.2) /
        (count + 1.2 * (0.25 + (0.75 * length) / average));
    const date = messages[index]!.createdAt.slice(0, 10);
    if (days.some((day) => date.endsWith(day))) score += 5;
    if (score) hits.push({ index, score });
  });
  hits.sort((a, b) => b.score - a.score || b.index - a.index);
  return { hits, words, phrases, asked };
}

/** A hit with the question it answers, or the answer it got. */
export function neighbours(messages: readonly Searched[], index: number): number[] {
  const { role } = messages[index]!;
  const other = role === 'user' ? index + 1 : index - 1;
  return messages[other] && messages[other]!.role !== role ? [index, other] : [index];
}

/** The part of a long text around what was found, or its start. */
export function passage(
  text: string,
  { words, phrases }: Pick<Found, 'words' | 'phrases'>,
  size: number,
): string {
  if (text.length <= size) return text;
  const places: { at: number; word: string; weight: number }[] = [];
  for (const { 0: original, index } of text.matchAll(token)) {
    const word = bare(fold(original));
    const weight = words.get(word);
    if (weight) places.push({ at: index, word, weight });
    if (places.length >= 400) break;
  }
  if (phrases.length) {
    const folded = fold(text);
    for (const phrase of phrases) {
      const at = folded.indexOf(phrase);
      if (at >= 0) places.push({ at, word: phrase, weight: 100 });
    }
    places.sort((a, b) => a.at - b.at);
  }
  let start = 0;
  let best = 0;
  places.forEach(({ at }, first) => {
    const seen = new Map<string, number>();
    for (let next = first; next < places.length && places[next]!.at < at + size * 0.7; next++)
      seen.set(places[next]!.word, places[next]!.weight);
    const worth = [...seen.values()].reduce((sum, weight) => sum + weight, 0);
    if (worth > best) {
      best = worth;
      start = at;
    }
  });
  start = Math.max(0, Math.min(start - Math.floor(size * 0.3), text.length - size));
  const end = start + size;
  return (start ? '…' : '') + text.slice(start, end).trim() + (end < text.length ? '…' : '');
}

const pause = 6 * 3_600_000;

/**
 * Cuts messages[from, to) into at most `most` stretches: at pauses and new days, and by size
 * where talk went on without one.
 */
export function divide(
  messages: readonly Searched[],
  from: number,
  to: number,
  most: number,
): { from: number; to: number }[] {
  const size = Math.max(1, Math.ceil((to - from) / most));
  const pieces: { from: number; to: number }[] = [];
  let start = from;
  for (let index = from + 1; index <= to; index++) {
    const before = messages[index - 1]!.createdAt;
    const next = index < to ? messages[index]!.createdAt : '';
    if (
      !next ||
      index - start >= size ||
      before.slice(0, 10) !== next.slice(0, 10) ||
      Date.parse(next) - Date.parse(before) > pause
    ) {
      pieces.push({ from: start, to: index });
      start = index;
    }
  }
  while (pieces.length > most) {
    let at = 0;
    for (let next = 1; next < pieces.length - 1; next++)
      if (pieces[next + 1]!.to - pieces[next]!.from < pieces[at + 1]!.to - pieces[at]!.from)
        at = next;
    pieces.splice(at, 2, { from: pieces[at]!.from, to: pieces[at + 1]!.to });
  }
  return pieces;
}

/** Words that set each stretch apart from the rest of the chat. */
export function topicsOf(
  messages: readonly Searched[],
  stretches: readonly { from: number; to: number }[],
): string[][] {
  const counts = stretches.map(({ from, to }) => {
    const own = new Map<string, number>();
    for (let index = from; index < to; index++)
      for (const [word, count] of indexOf(messages[index]!).counts)
        if (word.length > 3 && !hasDigit.test(word) && !stopWords.has(word))
          own.set(word, (own.get(word) ?? 0) + count);
    return own;
  });
  const spread = new Map<string, number>();
  for (const own of counts)
    for (const word of own.keys()) spread.set(word, (spread.get(word) ?? 0) + 1);
  return counts.map((own) =>
    [...own]
      .map(([word, count]) => ({
        word,
        worth: count * Math.log(1 + stretches.length / spread.get(word)!),
      }))
      .sort((a, b) => b.worth - a.worth)
      .slice(0, 4)
      .map(({ word }) => word),
  );
}

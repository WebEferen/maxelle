/** Finding personal data by rules and putting something else in its place. Nothing leaves here. */

export const personalKinds = {
  person: 'Person',
  company: 'Company',
  address: 'Address',
  place: 'Place',
  email: 'E-mail',
  phone: 'Phone',
  pesel: 'PESEL',
  nip: 'NIP',
  regon: 'REGON',
  iban: 'IBAN',
  'id-card': 'ID card',
  passport: 'Passport',
  card: 'Card',
  postcode: 'Postcode',
  'birth-date': 'Birth date',
  other: 'Hidden',
} as const;
export type PersonalKind = keyof typeof personalKinds;

export interface TextUnit {
  text: string;
  /** Words that stand beside it, such as a column header or the cell before. */
  label?: string;
}
export interface Found {
  start: number;
  end: number;
  kind: PersonalKind;
}
/** A detector reads one piece of text. */
export type Detector = (unit: TextUnit) => Found[] | Promise<Found[]>;

export interface Candidate {
  kind: PersonalKind;
  value: string;
  replacement: string;
  hidden: boolean;
}
/** One place a replacement was put: the words that stood there and what is beside it. */
export interface HiddenPlace {
  form: string;
  before: string;
  after: string;
}
export interface HiddenEntry {
  replacement: string;
  value: string;
  /** Only when the value stood in more than one form, such as a name in another case. */
  places?: HiddenPlace[];
}
export interface Swap {
  pattern: RegExp;
  to: string;
}
export interface Hit {
  start: number;
  end: number;
  to: string;
}

const digitsOf = (value: string) => value.replace(/\D/g, '');
const weighted = (digits: readonly number[], weights: readonly number[]) =>
  weights.reduce((sum, weight, index) => sum + weight * digits[index]!, 0);
/** Digits and letters as numbers, A being 10. */
const worth = (value: string) => [...value].map((sign) => parseInt(sign, 36));

export function validPesel(value: string): boolean {
  if (!/^\d{11}$/.test(value)) return false;
  const digits = worth(value);
  const month = Number(value.slice(2, 4));
  const year = [1900, 2000, 2100, 2200, 1800][Math.floor(month / 20)]! + Number(value.slice(0, 2));
  const day = Number(value.slice(4, 6));
  const date = new Date(Date.UTC(year, (month % 20) - 1, day));
  if (month % 20 < 1 || month % 20 > 12 || date.getUTCDate() !== day) return false;
  return (10 - (weighted(digits, [1, 3, 7, 9, 1, 3, 7, 9, 1, 3]) % 10)) % 10 === digits[10];
}
export function validNip(value: string): boolean {
  if (!/^\d{10}$/.test(value) || /^0+$/.test(value)) return false;
  const digits = worth(value);
  return weighted(digits, [6, 5, 7, 2, 3, 4, 5, 6, 7]) % 11 === digits[9];
}
export function validRegon(value: string): boolean {
  if (!/^(?:\d{9}|\d{14})$/.test(value) || /^0+$/.test(value)) return false;
  const digits = worth(value);
  const check = (weights: readonly number[]) =>
    (weighted(digits, weights) % 11) % 10 === digits[weights.length];
  return (
    check([8, 9, 2, 3, 4, 5, 6, 7]) &&
    (value.length === 9 || check([2, 4, 8, 5, 0, 9, 7, 3, 6, 1, 2, 4, 8]))
  );
}
export function validIban(value: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(value)) return false;
  let rest = 0;
  for (const sign of value.slice(4) + value.slice(0, 4))
    for (const digit of String(parseInt(sign, 36))) rest = (rest * 10 + Number(digit)) % 97;
  return rest === 1;
}
export const validIdCard = (value: string): boolean =>
  /^[A-Z]{3}\d{6}$/.test(value) && weighted(worth(value), [7, 3, 1, 9, 7, 3, 1, 7, 3]) % 10 === 0;
export const validPassport = (value: string): boolean =>
  /^[A-Z]{2}\d{7}$/.test(value) && weighted(worth(value), [7, 3, 9, 1, 7, 3, 1, 7, 3]) % 10 === 0;
export function validCard(value: string): boolean {
  const lengths: [RegExp, number[]][] = [
    [/^4/, [13, 16, 19]],
    [/^(?:5[1-5]|2(?:2[2-9]|[3-6]\d|7[01]|720))/, [16]],
    [/^3[47]/, [15]],
    [/^3(?:0[0-5]|[68])/, [14]],
    [/^(?:6011|65|35)/, [16, 19]],
    [/^62/, [16, 17, 18, 19]],
    [/^(?:50|5[6-9]|6[37])/, [16, 18, 19]],
  ];
  if (!lengths.some(([start, sizes]) => start.test(value) && sizes.includes(value.length)))
    return false;
  const sum = [...value].reverse().reduce((total, sign, index) => {
    const digit = Number(sign) * (index % 2 ? 2 : 1);
    return total + (digit > 9 ? digit - 9 : digit);
  }, 0);
  return /^\d+$/.test(value) && sum % 10 === 0;
}

const months =
  'january|february|march|april|may|june|july|august|september|october|november|december|' +
  'stycznia|lutego|marca|kwietnia|maja|czerwca|lipca|sierpnia|września|października|listopada|grudnia';
const dates = new RegExp(
  `(?<![\\p{N}.,/-])(?:\\d{1,2}([./-])\\d{1,2}\\1(?:19|20)\\d\\d|(?:19|20)\\d\\d-\\d\\d-\\d\\d|\\d{1,2} (?:${months}) (?:19|20)\\d\\d)(?![\\p{N}]|[./-]\\p{N})`,
  'giu',
);
// The word stands shortly before the date, with no other number and no new sentence between.
const bornNear =
  /(?<!\p{L})(?:date of birth|birth ?date|born|d\.?o\.?b\.?|data urodzenia|urodzon[aey]|urodz\.|ur\.)(?!\p{L})(?:(?!\. \p{Lu})[^\d]){0,30}$/iu;
const phoneNear =
  /(?<!\p{L})(?:tel|telefon|phone|mobile|kom|komórka|komórkowy|fax|faks)(?!\p{L})/iu;

/** The date as year-month-day, or undefined when it is written another way. */
function isoDate(value: string): string | undefined {
  const numbers = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4})$/.exec(value);
  const iso = /^(\d{4})-(\d\d)-(\d\d)$/.exec(value);
  const [year, month, day] = numbers
    ? [numbers[3]!, numbers[2]!, numbers[1]!]
    : iso
      ? [iso[1]!, iso[2]!, iso[3]!]
      : [];
  return year && `${year}-${month!.padStart(2, '0')}-${day!.padStart(2, '0')}`;
}

interface Rule {
  kind: PersonalKind;
  pattern: RegExp;
  /** False, true, or the part of the match that is the value. */
  accept(value: string, before: string, label: string): boolean | string;
}

const mobile = '(?:45|50|51|53|57|60|66|69|72|73|78|79|88)';
const area = '(?:1[2-8]|2[2-59]|3[2-4]|4[1-468]|5[24-689]|6[1-3578]|7[14-7]|8[1-79]|9[145])';
const money = '(?: ?(?:zł|pln|eur|usd|gbp|chf|€|\\$|%))';
const near = (word: RegExp, before: string, label: string) =>
  word.test(before.slice(-30)) || word.test(label);

const rules: Rule[] = [
  {
    kind: 'email',
    pattern: /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,}/gu,
    accept: () => true,
  },
  {
    kind: 'iban',
    pattern: /(?<![\p{L}\p{N}])[A-Z]{2}\d{2}(?:[ \u00a0]?[A-Z0-9]){11,30}/gu,
    accept: (value) => {
      // Words in capitals can follow, so the longest beginning that checks out is taken.
      for (let end = value.length; end >= 15; end--)
        if (
          (end === value.length || /[ \u00a0]/.test(value[end]!)) &&
          validIban(value.slice(0, end).replace(/[ \u00a0]/g, ''))
        )
          return value.slice(0, end);
      return false;
    },
  },
  {
    // A Polish account number without its country.
    kind: 'iban',
    pattern: /(?<![\p{L}\p{N}])\d{2}(?:[ \u00a0]?\d{4}){6}(?![\p{N}])/gu,
    accept: (value) => validIban('PL' + digitsOf(value)),
  },
  {
    kind: 'card',
    pattern: /(?<![\p{N}]|\p{N}[ -])\d(?:[ -]?\d){12,18}(?![ -]?\p{N})/gu,
    accept: (value) => validCard(digitsOf(value)),
  },
  {
    kind: 'pesel',
    pattern: /(?<![\p{N}]|\p{N}[.,])\d{11}(?![\p{N}]|[.,]\p{N})/gu,
    accept: validPesel,
  },
  {
    kind: 'nip',
    pattern:
      /(?<![\p{N}]|\p{N}-)(?:PL[ ]?)?(?:\d{3}-\d{3}-\d{2}-\d{2}|\d{3}-\d{2}-\d{2}-\d{3}|\d{10})(?![\p{N}]|[-.,]\p{N})/gu,
    accept: (value, before, label) =>
      validNip(digitsOf(value)) &&
      (/\D/.test(value) || near(/(?<!\p{L})NIP(?!\p{L})/iu, before, label)),
  },
  {
    kind: 'regon',
    pattern: /(?<![\p{N}])(?:\d{14}|\d{9})(?![\p{N}]|[.,]\p{N})/gu,
    accept: (value, before, label) =>
      validRegon(value) && near(/(?<!\p{L})REGON(?!\p{L})/iu, before, label),
  },
  {
    kind: 'id-card',
    pattern: /(?<![\p{L}\p{N}])[A-Z]{3}[ ]?\d{6}(?![\p{L}\p{N}])/gu,
    accept: (value) => validIdCard(value.replace(' ', '')),
  },
  {
    kind: 'passport',
    pattern: /(?<![\p{L}\p{N}])[A-Z]{2}[ ]?\d{7}(?![\p{L}\p{N}])/gu,
    accept: (value) => validPassport(value.replace(' ', '')),
  },
  {
    kind: 'phone',
    pattern:
      /(?<![\p{L}\p{N}+])(?:\+|00(?=48))\d{1,3}(?:[ \u00a0.-]?(?:\(\d{1,4}\)|\d{1,4})){2,6}(?!\p{N})/gu,
    accept: (value) => {
      const digits = digitsOf(value).replace(/^00/, '');
      return digits.startsWith('48') ? digits.length === 11 : /^\d{8,15}$/.test(digits);
    },
  },
  {
    kind: 'phone',
    pattern: new RegExp(
      `(?<![\\p{N}+]|\\p{N}[ .,-]|(?:zł|pln|eur|usd) )${mobile}\\d[ -]\\d{3}[ -]\\d{3}(?![\\p{N}]|[ .,-]\\p{N}|${money})`,
      'giu',
    ),
    accept: () => true,
  },
  {
    kind: 'phone',
    pattern: new RegExp(
      `(?<![\\p{N}+]|\\p{N}[ .,-])(?:\\(${area}\\) ?|${area} )\\d{3}[ -]\\d{2}[ -]\\d{2}(?![\\p{N}])`,
      'gu',
    ),
    accept: () => true,
  },
  {
    kind: 'phone',
    pattern: /(?<![\p{L}\p{N}+])(?:\(\d{2,4}\) ?)?\d(?:[ .-]?\d){6,11}(?![\p{N}]|[.,]\p{N})/gu,
    accept: (value, before, label) =>
      digitsOf(value).length >= 7 &&
      (/(?<!\p{L})(?:tel|telefon|phone|mobile|kom|fax|faks)\.?(?: (?:no|number|nr)\.?)?\s*:?\s*$/iu.test(
        before,
      ) ||
        (!before.trim() && phoneNear.test(label))),
  },
  {
    kind: 'postcode',
    pattern:
      /(?<![\p{N}-])\d{2}-\d{3}[ \u00a0]+(?:(?:Nowy|Nowa|Nowe|Stary|Stara|Stare|Zielona|Jelenia|Ruda|Gorzów|Piotrków|Ostrów|Tomaszów|Środa|Dąbrowa) )?\p{Lu}\p{L}+(?:-\p{Lu}\p{L}+)?/gu,
    accept: (value) => !/\s(?:PLN|EUR|USD|GBP|CHF)$/.test(value),
  },
  {
    kind: 'birth-date',
    pattern: dates,
    accept: (_, before, label) => bornNear.test(before) || (!before.trim() && bornNear.test(label)),
  },
];

export const findByRules: Detector = ({ text, label = '' }) => {
  const found: Found[] = [];
  for (const { kind, pattern, accept } of rules)
    for (const match of text.matchAll(pattern)) {
      const answer = accept(match[0], text.slice(0, match.index), label);
      if (!answer) continue;
      const value = typeof answer === 'string' ? answer : match[0];
      found.push({ kind, start: match.index, end: match.index + value.length });
    }
  // Where two rules see the same place, the longer value wins, then the earlier rule.
  const kept: Found[] = [];
  for (const item of found.sort((a, b) => b.end - b.start - (a.end - a.start)))
    if (!kept.some(({ start, end }) => item.start < end && item.end > start)) kept.push(item);
  return kept.sort((a, b) => a.start - b.start);
};

/** What the labels of the model on this computer are called here. The rest is left alone. */
const modelKinds: Readonly<Record<string, PersonalKind>> = {
  PERSON_NAME: 'person',
  PERSON_ALIAS: 'person',
  ORGANIZATION_NAME: 'company',
  POSTAL_ADDRESS: 'address',
  LOCATION: 'place',
  GEO_LOCATION: 'place',
  EMAIL_ADDRESS: 'email',
  PHONE_NUMBER: 'phone',
  DATE_OF_BIRTH: 'birth-date',
  ...Object.fromEntries(
    [
      'PERSON_IDENTIFIER',
      'DOCUMENT_IDENTIFIER',
      'ACCOUNT_IDENTIFIER',
      'BANK_ACCOUNT_IDENTIFIER',
      'ORGANIZATION_IDENTIFIER',
      'VEHICLE_IDENTIFIER',
      'DEVICE_IDENTIFIER',
      'PAYMENT_CARD',
      'PAYMENT_CARD_SECURITY',
      'IP_ADDRESS',
      'AUTH_SECRET',
      'CONTACT_HANDLE',
    ].map((label) => [label, 'other' as const]),
  ),
};
/** A check digit or a fixed form says more than the model can. */
const certain: readonly PersonalKind[] = [
  'email',
  'pesel',
  'nip',
  'regon',
  'iban',
  'card',
  'id-card',
  'passport',
];

/** The word before the name of a street, which the model often leaves out. */
const street = /(?<!\p{L})(?:ul|al|os|pl)\. ?$/iu;

export interface ModelSpan {
  start: number;
  end: number;
  label: string;
}

/** The rules together with what the model saw in each of these pieces. */
export function withModel(
  units: readonly TextUnit[],
  spans: readonly (readonly ModelSpan[])[],
): Detector {
  const read = new Map(units.map((unit, index) => [unit, spans[index] ?? []]));
  return async (unit) => {
    let rules = await findByRules(unit);
    const added: Found[] = [];
    for (const span of read.get(unit) ?? []) {
      const kind = Object.hasOwn(modelKinds, span.label) ? modelKinds[span.label]! : undefined;
      let { start, end } = span;
      if (!kind || [...unit.text.slice(start, end)].filter((sign) => word.test(sign)).length < 2)
        continue;
      const over = rules.filter((item) => item.start < end && item.end > start);
      if (over.some((item) => certain.includes(item.kind))) continue;
      // Both saw a part of one value, such as a street with its postcode and town.
      for (const item of over)
        [start, end] = [Math.min(start, item.start), Math.max(end, item.end)];
      if (kind === 'address') start -= street.exec(unit.text.slice(0, start))?.[0].length ?? 0;
      rules = rules.filter((item) => !over.includes(item));
      added.push({ kind, start, end });
    }
    return [...rules, ...added].sort((a, b) => a.start - b.start);
  };
}

const numbered: readonly PersonalKind[] = [
  'phone',
  'pesel',
  'nip',
  'regon',
  'iban',
  'card',
  'id-card',
  'passport',
];

/** What makes two writings of a value one value. */
export function valueKey(kind: PersonalKind, value: string): string {
  if (kind === 'birth-date') return isoDate(value) ?? value.toLowerCase();
  if (!numbered.includes(kind)) return value.replace(/\s+/g, ' ').trim().toLowerCase();
  let key = value.replace(/[^\p{L}\p{N}+]/gu, '').toUpperCase();
  if (kind === 'phone') key = key.replace(/^(?:\+|00)48/, '').replace(/^00/, '+');
  if (kind === 'nip' || kind === 'iban') key = key.replace(/^PL/, '');
  return key;
}

const plain = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = /[\p{L}\p{N}]/u;
/** A value inside a longer word or number is another value. */
function bounded(source: string, first: string, last: string): string {
  const guard = (sign: string) =>
    /\p{N}/u.test(sign) ? '\\p{N}' : word.test(sign) ? '[\\p{L}\\p{N}]' : '';
  const before = guard(first);
  const after = guard(last);
  return (before && `(?<!${before})`) + source + (after && `(?!${after})`);
}

/** Endings of Polish names in their cases, the longest first. */
const endings =
  'owie|iego|iemu|iej|ego|emu|owi|iem|ami|ach|ich|ych|imi|ymi|em|om|ów|ie|ej|ym|im|a|ą|ę|e|y|i|o|u'.split(
    '|',
  );
/** Consonants that change before “e”: Robert, o Robercie; Piotr, o Piotrze. */
const softened: Record<string, string> = { t: 'c', d: 'dz', r: 'rz', ł: 'l', k: 'c', g: 'dz' };

/** One word of a name in any of its cases, as written or all in capitals. */
function inflected(name: string): string {
  if (!/^\p{Lu}\p{Ll}+$/u.test(name)) return plain(name);
  const ending = endings.find((entry) => name.endsWith(entry) && name.length - entry.length >= 2);
  const stem = ending ? name.slice(0, -ending.length) : name;
  if (stem.length < 2) return plain(name);
  const last = stem.at(-1)!;
  // The “e” that comes and goes: Marek, Marka; Paweł, Pawła.
  const head = stem.slice(0, -1).replace(/(?<=\p{L}{2})e(?=$)/u, /[kłc]/.test(last) ? '' : 'e');
  const fleeting = /[kłc]/.test(last) && /[^aąeęioóuy]$/u.test(head) ? 'e?' : '';
  const any = `(?:${endings.join('|')})${stem.length < 3 ? '' : '?'}`;
  const soft = softened[last];
  const forms = (start: string, tail: string, rest: string, soften?: string) =>
    start + fleeting + (soften ? `(?:${tail}${rest}|${soften}(?:ie|IE|e|E))` : tail + rest);
  return `(?:${name}|${forms(head, last, any, soft)}|${forms(
    head.toUpperCase(),
    last.toUpperCase(),
    any.toUpperCase(),
    soft?.toUpperCase(),
  )})`;
}

/** Finds a value however it is spaced. A name is found in its other cases too. */
export function valuePattern(kind: PersonalKind, value: string): RegExp {
  const key = valueKey(kind, value);
  if (numbered.includes(kind)) {
    const signs = [...key.replace(/^\+/, '')].join('[\\s.()-]{0,2}');
    const lead =
      kind === 'phone'
        ? key.startsWith('+')
          ? '(?:\\+|00)'
          : '(?:(?:\\+|00)48[ \\u00a0.-]?)?\\(?'
        : kind === 'nip' || kind === 'iban'
          ? '(?:PL[ \\u00a0]?)?'
          : '';
    const first = /\p{L}/u.test(key[0]!) ? key[0]! : '0';
    // The guard stands before the digits, so a country in front of them does not get past it.
    return new RegExp(bounded(lead + signs, lead ? '' : first, key.at(-1)!), 'giu');
  }
  if (kind === 'birth-date' && isoDate(value)) {
    const [year, month, day] = key.split('-') as [string, string, string];
    const [m, d] = [Number(month), Number(day)];
    return new RegExp(
      `(?<!\\p{N})(?:0?${d}[./-]0?${m}[./-]${year}|${year}-${month}-${day})(?!\\p{N})`,
      'giu',
    );
  }
  const words = value.trim().split(/\s+/);
  if (kind === 'person') {
    const forms = words.map((name) => name.split('-').map(inflected).join('-'));
    const boundedName = (source: string) => `(?<![\\p{L}\\p{N}])${source}(?![\\p{L}\\p{N}])`;
    // The family name alone means the same person.
    const alone = words.length > 1 && words.at(-1)!.length > 2 ? [forms.at(-1)!] : [];
    return new RegExp([forms.join('\\s+'), ...alone].map(boundedName).join('|'), 'gu');
  }
  const source = words.map(plain).join('\\s+');
  return new RegExp(bounded(source, words[0]![0]!, words.at(-1)!.at(-1)!), 'giu');
}

/** Never two hits over the same letters. The longest goes first. */
export function findHits(text: string, swaps: readonly Swap[]): Hit[] {
  const all: Hit[] = [];
  for (const { pattern, to } of swaps)
    for (const match of text.matchAll(pattern))
      if (match[0]) all.push({ start: match.index, end: match.index + match[0].length, to });
  const kept: Hit[] = [];
  for (const hit of all.sort((a, b) => b.end - b.start - (a.end - a.start)))
    if (!kept.some(({ start, end }) => hit.start < end && hit.end > start)) kept.push(hit);
  return kept.sort((a, b) => a.start - b.start);
}

export const hideSwaps = (candidates: readonly Candidate[]): Swap[] =>
  candidates
    .filter(({ hidden }) => hidden)
    .map(({ kind, value, replacement }) => ({
      pattern: valuePattern(kind, value),
      to: replacement,
    }));

/** Turns replacements back. “PESEL 1” is not the start of “PESEL 10”. */
export const restoreSwaps = (table: readonly HiddenEntry[]): Swap[] =>
  table.map(({ replacement, value }) => ({
    pattern: new RegExp(
      `(?<![\\p{L}\\p{N}])${replacement.split(' ').map(plain).join('[ \\u00a0]')}(?!\\p{N})`,
      'gu',
    ),
    to: value,
  }));

/** A cell, a column or a line ends the context, so a CSV file reads the same as its cells. */
const contextEnd = /[\n\r\t,;"]/;
const sides = (text: string, start: number, end: number) => ({
  before: text
    .slice(Math.max(0, start - 24), start)
    .split(contextEnd)
    .at(-1)!,
  after: text.slice(end, end + 24).split(contextEnd)[0]!,
});

/** The entries of the table, each with the form that stood at every place of the document. */
export function hiddenEntries(
  texts: readonly string[],
  candidates: readonly Candidate[],
): HiddenEntry[] {
  const hidden = candidates.filter((item) => item.hidden);
  const places = new Map<string, HiddenPlace[]>();
  const swaps = hideSwaps(hidden);
  for (const text of texts) {
    let made = '';
    let done = 0;
    const found: { to: string; form: string; start: number }[] = [];
    for (const { start, end, to } of findHits(text, swaps)) {
      made += text.slice(done, start);
      found.push({ to, form: text.slice(start, end), start: made.length });
      made += to;
      done = end;
    }
    made += text.slice(done);
    for (const { to, form, start } of found) {
      let list = places.get(to);
      if (!list) places.set(to, (list = []));
      list.push({ form, ...sides(made, start, start + to.length) });
    }
  }
  // The table is sent in one request, so the places of a huge document are not all kept.
  let room = 200_000;
  return hidden.map(({ replacement, value }) => {
    const list = places.get(replacement) ?? [];
    if (list.length > 500 || !list.some(({ form }) => form !== value))
      return { replacement, value };
    room -= JSON.stringify(list).length;
    return room < 0 ? { replacement, value } : { replacement, value, places: list };
  });
}

/**
 * Where the replacements stand in a copy and what each turns back into. It remembers what it
 * gave, so one reading of a document takes a new restorer.
 */
export function restorer(table: readonly HiddenEntry[]): (text: string) => Hit[] {
  const swaps = restoreSwaps(table);
  const byName = new Map(table.map((entry) => [entry.replacement, entry]));
  const used = new Set<HiddenPlace>();
  return (text) =>
    findHits(text, swaps).map((hit) => {
      const entry = byName.get(text.slice(hit.start, hit.end).replace(/\u00a0/g, ' '));
      if (!entry?.places) return hit;
      const here = sides(text, hit.start, hit.end);
      // A copy that was edited since is still matched by the side that did not change.
      const like = [
        (place: HiddenPlace) => place.before === here.before && place.after === here.after,
        (place: HiddenPlace) => here.before.length > 3 && place.before === here.before,
        (place: HiddenPlace) => here.after.length > 3 && place.after === here.after,
      ];
      for (const same of like) {
        const matching = entry.places.filter(same);
        const place = matching.find((item) => !used.has(item)) ?? matching[0];
        if (!place) continue;
        used.add(place);
        return { ...hit, to: place.form };
      }
      return hit;
    });
}

/** The next free replacement of a kind. One that already stands in the text is passed over. */
function nextReplacement(
  kind: PersonalKind,
  units: readonly TextUnit[],
  taken: readonly string[],
): string {
  for (let number = 1; ; number++) {
    const made = `${personalKinds[kind]} ${number}`;
    const there = new RegExp(`(?<![\\p{L}\\p{N}])${made}(?!\\p{N})`, 'u');
    if (!taken.includes(made) && !units.some(({ text }) => there.test(text))) return made;
  }
}

/** Every value the detectors see, once each, in the order of the document. */
export async function findPersonalData(
  units: readonly TextUnit[],
  detectors: readonly Detector[] = [findByRules],
): Promise<Candidate[]> {
  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  for (const unit of units)
    for (const detect of detectors)
      for (const { start, end, kind } of await detect(unit)) {
        const value = unit.text.slice(start, end);
        const key = kind + '\n' + valueKey(kind, value);
        if (seen.has(key)) continue;
        // Another case of a name that is on the list already.
        if (
          kind === 'person' &&
          candidates.some(
            (item) =>
              item.kind === 'person' &&
              valuePattern('person', item.value).exec(value)?.[0] === value,
          )
        )
          continue;
        seen.add(key);
        const taken = candidates.map(({ replacement }) => replacement);
        candidates.push({
          kind,
          value,
          hidden: true,
          replacement: nextReplacement(kind, units, taken),
        });
      }
  return candidates;
}

/**
 * Hides what the person selected, everywhere. Returns the new list and the places in it, or
 * undefined when the words stand nowhere as they were given.
 */
export function addSelection(
  candidates: readonly Candidate[],
  selected: string,
  units: readonly TextUnit[],
): { candidates: Candidate[]; added: number[] } | undefined {
  let next = [...candidates];
  const added: number[] = [];
  // A selection over several cells or lines holds several values.
  for (const value of selected.split(/[\t\r\n]+/).map((item) => item.trim())) {
    if ([...value].filter((sign) => word.test(sign)).length < 2) continue;
    const key = value.replace(/\s+/g, ' ').toLowerCase();
    const known = next.findIndex(
      (item) => valueKey(item.kind, item.value) === valueKey(item.kind, value),
    );
    if (known >= 0) {
      next[known] = { ...next[known]!, hidden: true };
      added.push(known);
      continue;
    }
    const pattern = valuePattern('other', key);
    if (!units.some(({ text }) => text.match(pattern))) continue;
    const taken = next.map(({ replacement }) => replacement);
    added.push(next.length);
    next = [
      ...next,
      { kind: 'other', value, hidden: true, replacement: nextReplacement('other', units, taken) },
    ];
  }
  return added.length ? { candidates: next, added } : undefined;
}

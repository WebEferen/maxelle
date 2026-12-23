// Loaded only when a spreadsheet is opened or made. See sheet.ts.
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  areaName,
  columnName,
  moveFormula,
  offsetFormula,
  parseArea,
  parseSpot,
  quotedSheet,
  shiftSpan,
  type Move,
  type NumberFormat,
  type Shift,
} from '@maxelle/core';
import {
  Book,
  colOf,
  isFault,
  keyOf,
  mostCells,
  readInput,
  rowOf,
  type Cell,
  type Fault,
  type Sheet,
  type Value,
} from './sheet-book.js';
import { csvRows } from './views/file-card.js';

const mostBytes = 100_000_000;
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRelations = 'http://schemas.openxmlformats.org/package/2006/relationships';
const contentOf = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';

type Parts = Record<string, Uint8Array>;
export interface Workbook {
  book: Book;
  /** The file with everything in the book. What the editor does not know stays as it was. */
  save(): Uint8Array;
}

const entities: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};
const decode = (value: string) =>
  value
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) =>
      name
        ? (entities[name] ?? all)
        : String.fromCodePoint(Math.min(0x10ffff, dec ? Number(dec) : parseInt(hex, 16))),
    )
    .replace(/_x([0-9a-f]{4})_/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
const escape = (value: string) =>
  value
    .replace(/_(?=x[0-9a-f]{4}_)/gi, '_x005F_')
    .replace(
      /[\x00-\x08\x0b-\x1f\ufffe\uffff]/g,
      (sign) => `_x${sign.charCodeAt(0).toString(16).padStart(4, '0')}_`,
    )
    .replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`);

interface Element {
  whole: string;
  head: string;
  body: string;
}
/** Elements of one name, which never hold one another. */
const pattern = (name: string) =>
  new RegExp(`<((?:[\\w-]+:)?${name})(?=[\\s/>])([^>]*?)(?:/>|>([\\s\\S]*?)</\\1>)`, 'g');
const elements = (xml: string, name: string): Element[] =>
  [...xml.matchAll(pattern(name))].map(([whole, , head = '', body = '']) => ({
    whole,
    head,
    body,
  }));
const element = (xml: string, name: string): Element | undefined => elements(xml, name)[0];
function attributes(head: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const [, name, double, single] of head.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g))
    found[name!] = decode(double ?? single ?? '');
  return found;
}
/** The text of every <t> inside, without the reading aids of Japanese. */
const words = (xml: string) =>
  elements(xml.replace(pattern('rPh'), ''), 't')
    .map(({ body }) => decode(body))
    .join('');

const newFunctions =
  /(?<![\w.])(XLOOKUP|XMATCH|IFS|SWITCH|MAXIFS|MINIFS|CONCAT|TEXTJOIN|LET|FILTER|SORT|SORTBY|UNIQUE|SEQUENCE|STDEV\.[SP]|VAR\.[SP]|PERCENTILE\.(?:INC|EXC)|QUARTILE\.(?:INC|EXC)|RANK\.(?:EQ|AVG))\(/gi;
const fromFile = (formula: string) => formula.replace(/_xl(?:fn|ws|pm)\./g, '');
const toFile = (formula: string) =>
  formula.replace(/("(?:[^"]|"")*")|([^"]+)/g, (_, quoted, rest) =>
    quoted ? quoted : String(rest).replace(newFunctions, '_xlfn.$1('),
  );

function unpack(data: Uint8Array): Parts {
  let budget = mostBytes;
  let count = 0;
  return unzipSync(data, {
    // The sizes are checked before unpacking, so a small file cannot fill the memory.
    filter: ({ originalSize }) => {
      if ((budget -= originalSize) < 0 || ++count > 5000)
        throw new Error('This spreadsheet is too large to open.');
      return true;
    },
  });
}
const read = (parts: Parts, name: string): string => (parts[name] ? strFromU8(parts[name]) : '');

interface Relation {
  id: string;
  type: string;
  target: string;
}
const folderOf = (part: string) => part.slice(0, part.lastIndexOf('/') + 1);
const relationsPart = (part: string) =>
  `${folderOf(part)}_rels/${part.slice(folderOf(part).length)}.rels`;
function resolve(from: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const path = folderOf(from).split('/').filter(Boolean);
  for (const step of target.split('/'))
    if (step === '..') path.pop();
    else if (step !== '.') path.push(step);
  return path.join('/');
}
const relationsOf = (parts: Parts, part: string): Relation[] =>
  elements(read(parts, relationsPart(part)), 'Relationship').map(({ head }) => {
    const { Id = '', Type = '', Target = '', TargetMode } = attributes(head);
    return {
      id: Id,
      type: Type.slice(Type.lastIndexOf('/') + 1),
      target: TargetMode === 'External' ? '' : resolve(part, Target),
    };
  });

interface Font {
  xml: string;
  bold: boolean;
  italic: boolean;
}
interface Xf {
  xml: string;
  font: number;
  numFmt: number;
}
const flag = (xml: string, name: string) => {
  const found = element(xml, name);
  return !!found && !/val\s*=\s*"(?:0|false)"/.test(found.head);
};
function formatOf(id: number, code: string | undefined): NumberFormat {
  if (id === 9 || id === 10) return 'percent';
  if ((id >= 14 && id <= 17) || id === 22) return 'date';
  if ((id >= 1 && id <= 8) || (id >= 37 && id <= 44))
    return id === 1 || id === 3 ? 'plain' : 'amount';
  if (code === undefined) return 'plain';
  const bare = code.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '');
  if (bare.includes('%')) return 'percent';
  if (/[yd]/i.test(bare)) return 'date';
  return /[#0][.]0/.test(bare) ? 'amount' : 'plain';
}
const writtenFormat: Readonly<Record<NumberFormat, number>> = {
  plain: 0,
  amount: 4,
  percent: 10,
  date: 14,
};

class Styles {
  #xml: string;
  readonly fonts: Font[];
  readonly xfs: Xf[];
  readonly #codes = new Map<number, string>();
  readonly #made = new Map<string, number>();
  #changed = false;

  constructor(xml: string) {
    this.#xml = xml;
    for (const { head } of elements(element(xml, 'numFmts')?.body ?? '', 'numFmt')) {
      const { numFmtId, formatCode = '' } = attributes(head);
      this.#codes.set(Number(numFmtId), formatCode);
    }
    this.fonts = elements(element(xml, 'fonts')?.body ?? '', 'font').map(({ whole, body }) => ({
      xml: whole,
      bold: flag(body, 'b'),
      italic: flag(body, 'i'),
    }));
    this.xfs = elements(element(xml, 'cellXfs')?.body ?? '', 'xf').map(({ whole, head }) => {
      const { fontId = '0', numFmtId = '0' } = attributes(head);
      return { xml: whole, font: Number(fontId), numFmt: Number(numFmtId) };
    });
  }
  look(index: number): Pick<Cell, 'bold' | 'italic' | 'format'> {
    const xf = this.xfs[index];
    const font = this.fonts[xf?.font ?? 0];
    const format = xf ? formatOf(xf.numFmt, this.#codes.get(xf.numFmt)) : 'plain';
    return {
      ...(font?.bold ? { bold: true } : {}),
      ...(font?.italic ? { italic: true } : {}),
      ...(format === 'plain' ? {} : { format }),
    };
  }
  /** The style of the file that looks like the cell, made when there is none. */
  indexOf(cell: Cell): number {
    const base = cell.xf ?? 0;
    const had = this.look(base);
    const bold = cell.bold ?? false;
    const italic = cell.italic ?? false;
    const format = cell.format ?? 'plain';
    if (
      (had.bold ?? false) === bold &&
      (had.italic ?? false) === italic &&
      (had.format ?? 'plain') === format
    )
      return base;
    const key = `${base} ${bold} ${italic} ${format}`;
    let found = this.#made.get(key);
    if (found !== undefined) return found;
    const xf = this.xfs[base];
    if (!xf || !this.fonts.length) return base;
    const font = this.#font(xf.font, bold, italic);
    const numFmt = (had.format ?? 'plain') === format ? xf.numFmt : writtenFormat[format];
    const put = (xml: string, name: string, value: number) => {
      const next = `${name}="${value}"`;
      const known = new RegExp(`\\s${name}="[^"]*"`);
      return known.test(xml)
        ? xml.replace(known, ' ' + next)
        : xml.replace(/^<([\w:-]+)/, `<$1 ${next}`);
    };
    let xml = put(put(xf.xml, 'numFmtId', numFmt), 'fontId', font);
    xml = put(put(xml, 'applyNumberFormat', 1), 'applyFont', 1);
    found = this.xfs.push({ xml, font, numFmt }) - 1;
    this.#made.set(key, found);
    this.#changed = true;
    return found;
  }
  #font(base: number, bold: boolean, italic: boolean): number {
    const from = this.fonts[base] ?? this.fonts[0]!;
    if (from.bold === bold && from.italic === italic) return base;
    const prefix = /^<([\w-]+:)?/.exec(from.xml)?.[1] ?? '';
    const body = (element(from.xml, 'font')?.body ?? '')
      .replace(pattern('b'), '')
      .replace(pattern('i'), '');
    const xml = `<${prefix}font>${bold ? `<${prefix}b/>` : ''}${italic ? `<${prefix}i/>` : ''}${body}</${prefix}font>`;
    const known = this.fonts.findIndex((font) => font.xml === xml);
    return known >= 0 ? known : this.fonts.push({ xml, bold, italic }) - 1;
  }
  xml(): string | undefined {
    if (!this.#changed) return undefined;
    const list = (name: string, items: readonly { xml: string }[], xml: string) =>
      xml.replace(pattern(name), (_, tag: string, head: string) => {
        const counted = head.replace(/\scount="\d*"/, '');
        return `<${tag} count="${items.length}"${counted}>${items.map((item) => item.xml).join('')}</${tag}>`;
      });
    return list('cellXfs', this.xfs, list('fonts', this.fonts, this.#xml));
  }
}

const widthPixels = (width: number) => Math.round(width * 7 + 5);

function readSheet(
  xml: string,
  sheet: Sheet,
  shared: readonly string[],
  styles: Styles,
  budget: { cells: number },
): void {
  for (const { head } of elements(element(xml, 'cols')?.body ?? '', 'col')) {
    const { min, max, width } = attributes(head);
    if (width === undefined) continue;
    const last = Math.min(Number(max), Number(min) + 999);
    for (let col = Number(min); col <= last; col++)
      sheet.widths.set(col - 1, widthPixels(Number(width)));
  }
  const masters = new Map<string, { formula: string; row: number; col: number }>();
  let row = -1;
  for (const { head, body } of elements(element(xml, 'sheetData')?.body ?? '', 'row')) {
    const number = /\sr="(\d+)"/.exec(head)?.[1];
    row = number ? Number(number) - 1 : row + 1;
    const notes = head.replace(/\s(?:r|spans)="[^"]*"/g, '').trim();
    if (notes) sheet.rowNotes.set(row, notes);
    let col = -1;
    for (const item of elements(body, 'c')) {
      const about = attributes(item.head);
      col = (about.r ? parseSpot(about.r)?.col : undefined) ?? col + 1;
      if (--budget.cells < 0) throw new Error('This spreadsheet is too large to open.');
      const stored = element(item.body, 'v')?.body;
      let value: Value | Fault | undefined;
      if (about.t === 'inlineStr') value = words(element(item.body, 'is')?.body ?? '');
      else if (stored !== undefined)
        value =
          about.t === 's'
            ? (shared[Number(stored)] ?? '')
            : about.t === 'str' || about.t === 'd'
              ? decode(stored)
              : about.t === 'b'
                ? stored === '1'
                : about.t === 'e'
                  ? { error: decode(stored) }
                  : Number(stored);
      const xf = Number(about.s ?? 0);
      const cell: Cell = {
        ...styles.look(xf),
        ...(about.s === undefined ? {} : { xf }),
        ...(value === undefined ? {} : { value }),
        raw: item.whole,
      };
      const formula = element(item.body, 'f');
      if (formula) {
        const { t, si = '', ref } = attributes(formula.head);
        const text = fromFile(decode(formula.body));
        if (t === 'shared') {
          if (text) masters.set(si, { formula: text, row, col });
          const master = masters.get(si);
          if (master)
            cell.formula =
              text || offsetFormula(master.formula, row - master.row, col - master.col);
        } else if (t !== 'dataTable' && text) {
          cell.formula = text;
          if (t === 'array' && ref) cell.array = ref;
        }
      }
      sheet.cells.set(keyOf(row, col), cell);
    }
  }
}

export function openWorkbook(data: Uint8Array): Workbook {
  let parts: Parts;
  try {
    parts = unpack(data);
  } catch (error) {
    throw error instanceof Error && error.message.includes('too large')
      ? error
      : new Error('This spreadsheet could not be read.');
  }
  const root =
    relationsOf(parts, '').find(({ type }) => type === 'officeDocument')?.target ??
    'xl/workbook.xml';
  const xml = read(parts, root);
  const links = relationsOf(parts, root);
  const sharedPart = links.find(({ type }) => type === 'sharedStrings')?.target ?? '';
  const stylesPart = links.find(({ type }) => type === 'styles')?.target ?? '';
  const shared = elements(read(parts, sharedPart), 'si').map(({ body }) => words(body));
  const styles = new Styles(read(parts, stylesPart));

  const book = new Book();
  const budget = { cells: mostCells };
  /** Every sheet of the file in its order, also chart sheets the editor does not show. */
  const listed = elements(element(xml, 'sheets')?.body ?? '', 'sheet').map(({ whole, head }) => {
    const about = attributes(head);
    const relation =
      about['r:id'] ?? Object.entries(about).find(([name]) => /:id$/.test(name))?.[1];
    const link = links.find(({ id }) => id === relation);
    let sheet: Sheet | undefined;
    if (link?.type === 'worksheet' && parts[link.target]) {
      sheet = book.newSheet(about.name ?? 'Sheet', link.target);
      readSheet(read(parts, link.target), sheet, shared, styles, budget);
      book.sheets.push(sheet);
    }
    return { whole, name: about.name ?? '', sheet, relation: relation ?? '' };
  });
  if (!book.sheets.length) throw new Error('This spreadsheet could not be read.');

  const definitions = elements(element(xml, 'definedNames')?.body ?? '', 'definedName').map(
    ({ head, body }) => {
      const about = attributes(head);
      const local =
        about.localSheetId === undefined ? undefined : listed[Number(about.localSheetId)];
      return {
        name: about.name ?? '',
        formula: decode(body),
        head: head.replace(/\slocalSheetId="[^"]*"/, ''),
        local,
      };
    },
  );
  for (const { name, formula, local } of definitions)
    if (!name.startsWith('_xlnm.')) {
      const sheet = local?.sheet ? book.sheets.indexOf(local.sheet) : -1;
      book.names.push({ name, formula, ...(sheet < 0 ? {} : { sheet }) });
    }

  for (const sheet of book.sheets)
    for (const link of relationsOf(parts, sheet.part!))
      if (link.type === 'table') {
        const ref = attributes(element(read(parts, link.target), 'table')?.head ?? '').ref;
        if (ref)
          book.tables.push({
            name: link.target,
            formula: `${quotedSheet(sheet.name)}!${ref}`,
          });
      }

  return {
    book,
    save: () => writeWorkbook(data, parts, { book, root, listed, definitions, styles, stylesPart }),
  };
}

interface Source {
  book: Book;
  root: string;
  listed: { whole: string; name: string; sheet: Sheet | undefined; relation: string }[];
  definitions: {
    name: string;
    formula: string;
    head: string;
    local: Source['listed'][number] | undefined;
  }[];
  styles: Styles;
  stylesPart: string;
}

const same = (before: Value | Fault | undefined, after: Value | Fault | undefined) => {
  if (typeof before === 'number' && typeof after === 'number')
    return Math.abs(before - after) <= 1e-9 * Math.max(1, Math.abs(before), Math.abs(after));
  return isFault(before) && isFault(after) ? before.error === after.error : before === after;
};

/** A formula or a range after all moves, seen from a sheet that had this name in the file. */
function follow(text: string, own: string, moves: readonly Move[]): string {
  let name = own;
  return moves.reduce((value, move) => {
    const next = moveFormula(value, name, move);
    if ('name' in move && move.name !== undefined && move.sheet === name) name = move.name;
    return next;
  }, text);
}
const followArea = (ref: string, own: string, moves: readonly Move[]) =>
  follow(ref.replace(/\$/g, ''), own, moves);

/** Ranges and formulas that a sheet holds beside its cells. */
function moveMarkup(xml: string, own: string, moves: readonly Move[]): string {
  if (!moves.length) return xml;
  const areas = (list: string) =>
    list
      .split(/\s+/)
      .map((ref) => followArea(ref, own, moves))
      .filter((ref) => !ref.includes('#REF!'))
      .join(' ');
  let next = xml;
  for (const name of [
    'mergeCell',
    'hyperlink',
    'conditionalFormatting',
    'dataValidation',
    'ignoredError',
    'protectedRange',
    'autoFilter',
    'comment',
  ])
    next = next.replace(pattern(name), (whole) => {
      let gone = false;
      const moved = whole.replace(/\s(ref|sqref)="([^"]*)"/, (_, key: string, list: string) => {
        const value = areas(list);
        gone = !value || (name === 'mergeCell' && !value.includes(':'));
        return ` ${key}="${value}"`;
      });
      return gone ? '' : moved;
    });
  next = next.replace(
    /<((?:[\w-]+:)?(?:formula|formula1|formula2|f))(\s[^>]*)?>([^<]*)<\/\1>/g,
    (_, tag: string, head = '', body: string) =>
      `<${tag}${head}>${escape(follow(decode(body), own, moves))}</${tag}>`,
  );
  next = next.replace(
    /<(xm:sqref)>([^<]*)<\/\1>/g,
    (_, tag, list) => `<${tag}>${areas(list)}</${tag}>`,
  );
  for (const [list, item] of [
    ['mergeCells', 'mergeCell'],
    ['dataValidations', 'dataValidation'],
    ['hyperlinks', 'hyperlink'],
    ['ignoredErrors', 'ignoredError'],
    ['protectedRanges', 'protectedRange'],
  ] as const)
    next = next.replace(pattern(list), (whole) => {
      const count = elements(whole, item).length;
      return count ? whole.replace(/\scount="\d*"/, ` count="${count}"`) : '';
    });
  return next;
}

/** Pictures and charts stay beside the cells they were beside. */
function moveAnchors(xml: string, moves: readonly Shift[]): string {
  return xml.replace(/<((?:[\w-]+:)?(col|row|Column|Row))>(\d+)<\/\1>/g, (_, tag, kind, value) => {
    const axis = /^c/i.test(kind) ? 'col' : 'row';
    let place = Number(value);
    for (const move of moves)
      if (move.axis === axis) place = shiftSpan(place, place, move.at, move.count)?.[0] ?? move.at;
    return `<${tag}>${place}</${tag}>`;
  });
}

function cellXml(
  key: number,
  cell: Cell,
  value: Value | Fault | undefined,
  styles: Styles,
  prefix: string,
): string {
  const at = columnName(colOf(key)) + (rowOf(key) + 1);
  // A shared formula leans on its neighbours, so it is written out in full.
  if (cell.raw !== undefined && !cell.raw.includes('t="shared"') && same(cell.value, value)) {
    if (cell.raw.startsWith(`<c r="${at}"`)) return cell.raw;
    const open = /^<(?:[\w-]+:)?c(?=[\s/>])[^>]*?\/?>/.exec(cell.raw)![0];
    const moved = /\sr="[^"]*"/.test(open)
      ? open.replace(/\sr="[^"]*"/, ` r="${at}"`)
      : open.replace(/^<((?:[\w-]+:)?c)/, `<$1 r="${at}"`);
    return moved + cell.raw.slice(open.length);
  }
  const tag = (name: string, body: string, head = '') =>
    `<${prefix}${name}${head}>${body}</${prefix}${name}>`;
  const style = styles.indexOf(cell);
  const head = ` r="${at}"${style ? ` s="${style}"` : ''}`;
  const stored =
    value === undefined
      ? { type: '', text: '' }
      : isFault(value)
        ? { type: 'e', text: value.error }
        : typeof value === 'boolean'
          ? { type: 'b', text: value ? '1' : '0' }
          : typeof value === 'number'
            ? { type: '', text: String(value) }
            : { type: 'str', text: value };
  const kind = (type: string) => (type ? ` t="${type}"` : '');
  if (cell.formula !== undefined) {
    const array = cell.array ? ` t="array" ref="${cell.array}"` : '';
    // An error the editor cannot name is left for the program that opens the file.
    const known =
      !isFault(value) || /^#(NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A)$/.test(value.error);
    const result = known && value !== undefined ? tag('v', escape(stored.text)) : '';
    return tag(
      'c',
      tag('f', escape(toFile(cell.formula)), array) + result,
      head + (result ? kind(stored.type) : ''),
    );
  }
  if (value === undefined || value === '') return `<${prefix}c${head}/>`;
  if (typeof value === 'string')
    return tag(
      'c',
      tag('is', tag('t', escape(value), ' xml:space="preserve"')),
      head + ' t="inlineStr"',
    );
  return tag('c', tag('v', escape(stored.text)), head + kind(stored.type));
}

function columnsXml(xml: string, sheet: Sheet, moves: readonly Shift[], prefix: string): string {
  let segments = elements(element(xml, 'cols')?.body ?? '', 'col').map(({ head }) => {
    const { min, max } = attributes(head);
    return {
      min: Number(min) - 1,
      max: Number(max) - 1,
      head: head.replace(/\s(?:min|max)="[^"]*"/g, ''),
    };
  });
  for (const move of moves)
    if (move.axis === 'col')
      segments = segments.flatMap((segment) => {
        const span = shiftSpan(segment.min, segment.max, move.at, move.count);
        return span ? [{ ...segment, min: span[0], max: Math.min(span[1], 16_383) }] : [];
      });
  for (const [col, pixels] of sheet.widths) {
    const index = segments.findIndex(({ min, max }) => col >= min && col <= max);
    const found = segments[index];
    const head = found?.head ?? '';
    const known = Number(/\swidth="([^"]*)"/.exec(head)?.[1]);
    if (widthPixels(known) === pixels) continue;
    const own = `${head.replace(/\s(?:width|customWidth)="[^"]*"/g, '')} width="${((pixels - 5) / 7).toFixed(4)}" customWidth="1"`;
    const made = { min: col, max: col, head: own };
    if (!found) segments.push(made);
    else
      segments.splice(
        index,
        1,
        ...[{ ...found, max: col - 1 }, made, { ...found, min: col + 1 }].filter(
          ({ min, max }) => min <= max,
        ),
      );
  }
  segments.sort((a, b) => a.min - b.min);
  return segments.length
    ? `<${prefix}cols>${segments.map(({ min, max, head }) => `<${prefix}col min="${min + 1}" max="${max + 1}"${head}/>`).join('')}</${prefix}cols>`
    : '';
}

function sheetXml(
  xml: string,
  book: Book,
  sheet: Sheet,
  styles: Styles,
  own: string,
  moves: readonly Move[],
  shifts: readonly Shift[],
): string {
  const prefix = /<([\w-]+:)?worksheet[\s>]/.exec(xml)?.[1] ?? '';
  const data = pattern('sheetData').exec(xml);
  if (!data) throw new Error('This spreadsheet could not be saved.');
  let before = xml.slice(0, data.index);
  let after = xml.slice(data.index + data[0].length);
  before = moveMarkup(before, own, moves);
  after = moveMarkup(after, own, moves);

  const rows = new Map<number, number[]>();
  for (const row of sheet.rowNotes.keys()) rows.set(row, []);
  for (const key of sheet.cells.keys()) {
    const row = rows.get(rowOf(key));
    if (row) row.push(key);
    else rows.set(rowOf(key), [key]);
  }
  const body = [...rows]
    .sort(([a], [b]) => a - b)
    .map(([row, keys]) => {
      const notes = sheet.rowNotes.get(row);
      const cells = keys
        .sort((a, b) => a - b)
        .map((key) =>
          cellXml(
            key,
            sheet.cells.get(key)!,
            book.value(sheet, rowOf(key), colOf(key)),
            styles,
            prefix,
          ),
        );
      return `<${prefix}row r="${row + 1}"${notes ? ' ' + notes : ''}>${cells.join('')}</${prefix}row>`;
    })
    .join('');

  const used = book.used(sheet);
  const size = areaName({
    top: 0,
    left: 0,
    bottom: Math.max(0, used.rows - 1),
    right: Math.max(0, used.cols - 1),
  });
  before = before.replace(/(<(?:[\w-]+:)?dimension\s[^>]*?ref=")[^"]*(")/, `$1${size}$2`);
  if (sheet.resized) {
    const cols = columnsXml(before, sheet, shifts, prefix);
    before = pattern('cols').test(before)
      ? before.replace(pattern('cols'), () => cols)
      : before + cols;
  }
  return `${before}<${prefix}sheetData>${body}</${prefix}sheetData>${after}`;
}

function writeWorkbook(original: Uint8Array, parts: Parts, source: Source): Uint8Array {
  const { book, root, listed, definitions, styles, stylesPart } = source;
  const moves = book.moves();
  const kept = new Set(book.sheets);
  /** The name a sheet had in the file. */
  const nameInFile = new Map(listed.flatMap(({ sheet, name }) => (sheet ? [[sheet, name]] : [])));
  const shiftsOf = (sheet: Sheet) => {
    let name = nameInFile.get(sheet) ?? sheet.name;
    return moves.flatMap((move): Shift[] => {
      if (move.sheet !== name) return [];
      if ('axis' in move) return [move];
      name = move.name ?? name;
      return [];
    });
  };
  const stale = (sheet: Sheet) => {
    for (const [key, cell] of sheet.cells)
      if (
        cell.formula !== undefined &&
        !same(cell.value, book.value(sheet, rowOf(key), colOf(key)))
      )
        return true;
    return false;
  };
  const added = book.sheets.filter((sheet) => !nameInFile.has(sheet));
  const removed = listed.filter(({ sheet }) => sheet && !kept.has(sheet));
  const rewritten = book.sheets.filter(
    (sheet) => !nameInFile.has(sheet) || sheet.dirty || stale(sheet),
  );
  if (!rewritten.length && !removed.length && !moves.length) return original;

  const next: Parts = { ...parts };
  const put = (name: string, xml: string) => void (next[name] = strToU8(xml));
  const rootFolder = folderOf(root);
  let links = read(parts, relationsPart(root));
  let types = read(parts, '[Content_Types].xml');
  const append = (xml: string, tag: string, item: string) =>
    xml.replace(new RegExp(`</((?:[\\w-]+:)?${tag})>`), (end) => item + end);

  const entries = listed
    .filter(({ sheet }) => !sheet || kept.has(sheet))
    .map(({ whole, sheet }) => ({
      sheet,
      xml: sheet ? whole.replace(/\sname="[^"]*"/, () => ` name="${escape(sheet.name)}"`) : whole,
    }));
  let sheetId = Math.max(
    0,
    ...[...read(parts, root).matchAll(/\ssheetId="(\d+)"/g)].map((m) => Number(m[1])),
  );
  let number = 1;
  const madeParts = new Map<Sheet, string>();
  for (const sheet of added) {
    while (
      parts[`${rootFolder}worksheets/sheet${number}.xml`] ||
      [...madeParts.values()].includes(`${rootFolder}worksheets/sheet${number}.xml`)
    )
      number++;
    const name = `${rootFolder}worksheets/sheet${number}.xml`;
    madeParts.set(sheet, name);
    const id = `rIdMaxelle${number}`;
    links = append(
      links,
      'Relationships',
      `<Relationship Id="${id}" Type="${relations}/worksheet" Target="/${name}"/>`,
    );
    types = append(
      types,
      'Types',
      `<Override PartName="/${name}" ContentType="${contentOf}worksheet+xml"/>`,
    );
    entries.push({
      sheet,
      xml: `<sheet name="${escape(sheet.name)}" sheetId="${++sheetId}" r:id="${id}" xmlns:r="${relations}"/>`,
    });
  }
  const drop = (part: string) => {
    delete next[part];
    types = types.replace(pattern('Override'), (whole) =>
      whole.includes(`"/${part}"`) ? '' : whole,
    );
  };
  for (const { relation } of removed) {
    const link = relationsOf(parts, root).find(({ id }) => id === relation);
    if (!link) continue;
    links = links.replace(pattern('Relationship'), (whole) =>
      attributes(whole).Id === relation ? '' : whole,
    );
    drop(link.target);
    delete next[relationsPart(link.target)];
  }

  for (const sheet of rewritten) {
    const part = sheet.part ?? madeParts.get(sheet)!;
    const xml = sheet.part
      ? read(parts, sheet.part)
      : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${main}" xmlns:r="${relations}"><sheetData/></worksheet>`;
    put(
      part,
      sheetXml(
        xml,
        book,
        sheet,
        styles,
        nameInFile.get(sheet) ?? sheet.name,
        moves,
        shiftsOf(sheet),
      ),
    );
  }

  if (moves.length) {
    for (const sheet of book.sheets) {
      if (!sheet.part) continue;
      const own = nameInFile.get(sheet)!;
      const shifts = shiftsOf(sheet);
      for (const link of relationsOf(parts, sheet.part)) {
        const xml = read(parts, link.target);
        if (!xml) continue;
        if (link.type === 'table') {
          const ref = book.tables.find(({ name }) => name === link.target)?.formula;
          const area = ref?.slice(ref.lastIndexOf('!') + 1);
          if (area && parseArea(area))
            put(link.target, xml.replace(/\sref="[^"]*"/g, ` ref="${area}"`));
        } else if (link.type === 'comments') put(link.target, moveMarkup(xml, own, moves));
        else if (shifts.length && (link.type === 'drawing' || link.type === 'vmlDrawing'))
          put(link.target, moveAnchors(xml, shifts));
      }
    }
    for (const name of Object.keys(parts))
      if (/\/(?:charts|pivotCache)\/[^/]+\.xml$/.test(name)) {
        const xml = read(parts, name);
        const moved = moveMarkup(xml, '', moves).replace(/<worksheetSource\s[^>]*>/g, (whole) => {
          const { ref, sheet = '' } = attributes(whole);
          return ref
            ? whole.replace(/\sref="[^"]*"/, ` ref="${followArea(ref, sheet, moves)}"`)
            : whole;
        });
        if (moved !== xml) put(name, moved);
      }
  }

  const order = entries.map(({ sheet }) => sheet);
  const names = definitions.flatMap(({ head, local, formula }) => {
    if (local?.sheet && !kept.has(local.sheet)) return [];
    const at = local ? (local.sheet ? order.indexOf(local.sheet) : listed.indexOf(local)) : -1;
    const moved = follow(formula, '', moves);
    return [
      `<definedName${head}${at < 0 ? '' : ` localSheetId="${at}"`}>${escape(moved)}</definedName>`,
    ];
  });
  let workbook = read(parts, root)
    .replace(pattern('sheets'), () => `<sheets>${entries.map(({ xml }) => xml).join('')}</sheets>`)
    .replace(pattern('definedNames'), () =>
      names.length ? `<definedNames>${names.join('')}</definedNames>` : '',
    );
  // What the editor did not work out, like a function it does not know, is left to Excel.
  workbook = pattern('calcPr').test(workbook)
    ? workbook.replace(
        /<((?:[\w-]+:)?calcPr)(\s[^>]*?)?(\/?)>/,
        (_, tag, head = '', end) =>
          `<${tag}${String(head).replace(/\sfullCalcOnLoad="[^"]*"/, '')} fullCalcOnLoad="1"${end}>`,
      )
    : workbook.replace(
        /(<\/definedNames>|<\/sheets>)(?![\s\S]*<\/definedNames>)/,
        '$1<calcPr fullCalcOnLoad="1"/>',
      );
  put(root, workbook);

  const chain = relationsOf(parts, root).find(({ type }) => type === 'calcChain');
  if (chain) {
    drop(chain.target);
    links = links.replace(pattern('Relationship'), (whole) =>
      attributes(whole).Id === chain.id ? '' : whole,
    );
  }
  put(relationsPart(root), links);
  put('[Content_Types].xml', types);
  const styled = styles.xml();
  if (styled) put(stylesPart, styled);
  // A large sheet is saved while the person works, and level 6 took much longer for little.
  return zipSync(next, { level: 1 });
}

const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
/** An empty workbook with one sheet. */
export function blankWorkbook(): Uint8Array {
  const link = (id: number, type: string, target: string) =>
    `<Relationship Id="rId${id}" Type="${relations}/${type}" Target="${target}"/>`;
  const links = (items: string) =>
    `${head}<Relationships xmlns="${packageRelations}">${items}</Relationships>`;
  const type = (part: string, kind: string) =>
    `<Override PartName="/${part}" ContentType="${contentOf}${kind}+xml"/>`;
  const files: Record<string, string> = {
    '[Content_Types].xml': `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${type('xl/workbook.xml', 'sheet.main')}${type('xl/worksheets/sheet1.xml', 'worksheet')}${type('xl/styles.xml', 'styles')}</Types>`,
    '_rels/.rels': links(link(1, 'officeDocument', 'xl/workbook.xml')),
    'xl/workbook.xml': `${head}<workbook xmlns="${main}" xmlns:r="${relations}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': links(
      link(1, 'worksheet', 'worksheets/sheet1.xml') + link(2, 'styles', 'styles.xml'),
    ),
    'xl/styles.xml': `${head}<styleSheet xmlns="${main}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    'xl/worksheets/sheet1.xml': `${head}<worksheet xmlns="${main}" xmlns:r="${relations}"><dimension ref="A1"/><sheetData/></worksheet>`,
  };
  return zipSync(
    Object.fromEntries(Object.entries(files).map(([name, xml]) => [name, strToU8(xml)])),
  );
}

/** A CSV file as a workbook. Nothing in it becomes a formula. */
export function openCsv(text: string): Workbook {
  const clean = text.replace(/^\ufeff/, '');
  const rows = csvRows(clean, mostCells);
  const first = clean.split('\n', 1)[0]!;
  const decimalComma = first.split(';').length > first.split(',').length;
  const workbook = openWorkbook(blankWorkbook());
  const { book } = workbook;
  const sheet = book.sheets[0]!;
  let count = 0;
  rows.forEach((row, y) =>
    row.forEach((entry, x) => {
      if (!entry) return;
      if (++count > mostCells) throw new Error('This spreadsheet is too large to open.');
      sheet.cells.set(keyOf(y, x), readInput(entry, { decimalComma }));
    }),
  );
  sheet.dirty = true;
  return workbook;
}

// Loaded only when personal data is hidden or shown again. See anonymise.ts.
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  findHits,
  hideSwaps,
  moveFormula,
  restorer,
  restoreSwaps,
  type Candidate,
  type Hit,
  type HiddenEntry,
  type Swap,
  type TextUnit,
} from '@maxelle/core';
import { csvRows } from './views/file-card.js';
import { decodeText } from './files.js';

export type OfficeKind = 'docx' | 'xlsx' | 'csv';
export interface FileUnit extends TextUnit {
  where: string;
  /** Cells of one row belong on one line. */
  row?: number;
}

const stopped = 'A hidden value is still inside the file, so no copy was made.';
const unreadable = 'This document could not be read.';
const mostBytes = 100_000_000;

type Parts = Record<string, Uint8Array>;

function unpack(data: Uint8Array): Parts {
  let budget = mostBytes;
  let count = 0;
  try {
    return unzipSync(data, {
      filter: ({ name, originalSize }) => {
        if ((budget -= originalSize) < 0 || ++count > 5000) throw new Error('too large');
        return !name.endsWith('/');
      },
    });
  } catch {
    throw new Error(unreadable);
  }
}

interface Element {
  name: string;
  open: string;
  close: string;
  children: Node[];
}
interface Text {
  /** As it stands in the file. */
  raw: string;
}
type Node = Element | Text;
const isElement = (node: Node): node is Element => 'name' in node;

const token =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<[?!][^>]*>|<\/?[^\s/>]+(?:[^>"']|"[^"]*"|'[^']*')*>|[^<]+/g;

/** Enough of XML to change words and take elements out. Everything else stays letter for letter. */
function parse(xml: string): Element {
  const root: Element = { name: '', open: '', close: '', children: [] };
  const stack = [root];
  let read = 0;
  for (const [part] of xml.matchAll(token)) {
    read += part.length;
    const top = stack.at(-1)!;
    if (part.startsWith('<!--')) continue;
    if (part.startsWith('<?') || part.startsWith('<!') || !part.startsWith('<'))
      top.children.push({ raw: part });
    else if (part.startsWith('</')) {
      if (stack.length === 1 || part.slice(2, -1).trim() !== top.name) throw new Error(unreadable);
      top.close = part;
      stack.pop();
    } else {
      const made: Element = {
        name: /^<([^\s/>]+)/.exec(part)![1]!,
        open: part,
        close: '',
        children: [],
      };
      top.children.push(made);
      if (!part.endsWith('/>')) stack.push(made);
    }
  }
  if (stack.length !== 1 || read !== xml.length) throw new Error(unreadable);
  return root;
}
const written = (node: Node): string =>
  isElement(node) ? node.open + node.children.map(written).join('') + node.close : node.raw;

const local = (name: string) => name.slice(name.indexOf(':') + 1);
const elements = (node: Element): Element[] => node.children.filter(isElement);
function descendants(node: Element, name: string, found: Element[] = []): Element[] {
  for (const child of elements(node)) {
    if (local(child.name) === name) found.push(child);
    descendants(child, name, found);
  }
  return found;
}
const child = (node: Element, name: string) =>
  elements(node).find((entry) => local(entry.name) === name);
function prune(node: Element, gone: (element: Element) => boolean): void {
  node.children = node.children.filter((entry) => !isElement(entry) || !gone(entry));
  for (const entry of elements(node)) prune(entry, gone);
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
const escape = (value: string) => value.replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`);
const textOf = (raw: string) =>
  raw.startsWith('<![CDATA[') ? raw.slice(9, -3) : raw.startsWith('<') ? '' : decode(raw);
const inner = (node: Element): string =>
  node.children.map((entry) => (isElement(entry) ? inner(entry) : textOf(entry.raw))).join('');

const attribute = /\s([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
function attributes(node: Element): [string, string][] {
  return [...node.open.matchAll(attribute)].map(([, name, double, single]) => [
    name!,
    decode(double ?? single ?? ''),
  ]);
}
const get = (node: Element, name: string): string | undefined =>
  attributes(node).find(([key]) => key === name || local(key) === name)?.[1];
/** Undefined takes the attribute away. */
function set(node: Element, name: string, value: string | undefined): void {
  const next = value === undefined ? '' : ` ${name}="${escape(value)}"`;
  let found = false;
  node.open = node.open.replace(attribute, (whole, key: string) => {
    if (key !== name) return whole;
    found = true;
    return next;
  });
  if (!found && next) node.open = node.open.replace(/\s*\/?>$/, (end) => next + end);
}
function setText(node: Element, value: string): void {
  if (node.open.endsWith('/>')) node.open = node.open.slice(0, -2) + '>';
  node.close = `</${node.name}>`;
  node.children = [{ raw: escape(value) }];
}

/** One stretch of letters. It can lie over several runs. */
interface Piece {
  value: string;
  write?: (next: string) => void;
}
interface Unit {
  pieces: Piece[];
  where: string;
  label?: string;
  row?: number;
  /** Shown in the review and read by the rules. */
  shown: boolean;
  formula?: boolean;
}
const joined = (unit: Unit) => unit.pieces.map(({ value }) => value).join('');

function apply(unit: Unit, hits: readonly Hit[]): void {
  let start = 0;
  for (const piece of unit.pieces) {
    const end = start + piece.value.length;
    let next = '';
    let from = start;
    for (const hit of hits) {
      if (hit.end <= start || hit.start >= end) continue;
      next += piece.value.slice(from - start, Math.max(from, hit.start) - start);
      if (hit.start >= start) next += hit.to;
      from = Math.min(end, hit.end);
    }
    next += piece.value.slice(from - start);
    if (next !== piece.value) piece.write?.(next);
    start = end;
  }
}

function textPiece(node: Element): Piece {
  return {
    value: inner(node),
    write(next) {
      setText(node, next);
      if (node.name.startsWith('w:')) set(node, 'xml:space', 'preserve');
    },
  };
}
const nodePiece = (node: Text): Piece => ({
  value: textOf(node.raw),
  write: (next) => (node.raw = escape(next)),
});
const virtual: Readonly<Record<string, string>> = {
  tab: '\t',
  br: '\n',
  cr: '\n',
  noBreakHyphen: '-',
  softHyphen: '',
};
/** Numbers that place things on a page. */
const placing = new Set(['posOffset', 'col', 'row', 'colOff', 'rowOff', 'pctWidth', 'pctHeight']);
const formulas = new Set(['f', 'formula', 'formula1', 'formula2', 'definedName']);
const paragraphs = new Set(['p', 'si', 'is', 'text']);

interface Walk {
  where: string;
  shown: boolean;
  units: Unit[];
}

/** Every piece of text under an element, a paragraph at a time. */
function walk(node: Element, context: Walk, label = '', open?: [Piece[], Piece[]]): void {
  const name = local(node.name);
  if (name === 'tbl') return walkTable(node, context);
  if (paragraphs.has(name)) {
    const own: [Piece[], Piece[]] = [[], []];
    for (const entry of node.children) visit(node, entry, context, label, own);
    for (const pieces of own)
      if (pieces.length)
        context.units.push({
          pieces,
          where: context.where,
          shown: context.shown,
          ...(label ? { label } : {}),
        });
    return;
  }
  for (const entry of node.children) visit(node, entry, context, label, open);
}
function visit(
  parent: Element,
  node: Node,
  context: Walk,
  label: string,
  open: [Piece[], Piece[]] | undefined,
): void {
  if (!isElement(node)) {
    const value = textOf(node.raw);
    if (!value.trim() || placing.has(local(parent.name))) return;
    context.units.push({
      pieces: [nodePiece(node)],
      where: context.where,
      shown: context.shown,
      ...(label ? { label } : {}),
      ...(formulas.has(local(parent.name)) ? { formula: true } : {}),
    });
    return;
  }
  const name = local(node.name);
  if (open && (name === 't' || name === 'delText')) return void open[0].push(textPiece(node));
  if (open && name === 'instrText') return void open[1].push(textPiece(node));
  if (open && name in virtual && local(parent.name) === 'r')
    return void open[0].push({
      value: virtual[name]!,
      // Words that held a tab or a break are gone together with it.
      write: (next) => {
        if (!next) parent.children = parent.children.filter((entry) => entry !== node);
      },
    });
  // Reading aids of Japanese repeat the words.
  if (name === 'rPh') return;
  // The same drawing is written twice for older programs.
  walk(node, name === 'Fallback' ? { ...context, shown: false } : context, label, open);
}
/** A cell of a table is read with the cell before it and the head of its column. */
function walkTable(table: Element, context: Walk): void {
  const rows = elements(table).filter((entry) => local(entry.name) === 'tr');
  const cellsOf = (row: Element) => descendants(row, 'tc');
  const words = (cell: Element) => descendants(cell, 't').map(inner).join('').trim();
  const heads = rows[0] ? cellsOf(rows[0]).map(words) : [];
  rows.forEach((row, y) => {
    let before = '';
    cellsOf(row).forEach((cell, x) => {
      walk(cell, context, `${before} ${y ? (heads[x] ?? '') : ''}`.trim());
      before = words(cell);
    });
  });
}

/** Attributes that hold words people wrote. */
const wordy = new Set([
  'descr',
  'title',
  'alt',
  'name',
  'tooltip',
  'anchor',
  'instr',
  'display',
  'displayText',
  'value',
  'prompt',
  'error',
  'promptTitle',
  'errorTitle',
  'location',
  'string',
]);
const wordyValue = new Set(['alias', 'tag', 'default', 'statusText', 'helpText', 'listEntry']);
const shownAttributes = new Set(['descr', 'title', 'alt', 'tooltip', 'instr', 'displayText']);
/** Parts whose attributes are names of styles and fonts. */
const looks = /(?:^|\/)(?:styles|stylesWithEffects|numbering|fontTable|theme\d*)\.xml$/;
const nowhere = 'https://hidden.invalid/';
const percentDecoded = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

function attributeUnits(node: Element, units: Unit[]): void {
  const name = local(node.name);
  const external = name === 'Relationship' && get(node, 'TargetMode') === 'External';
  for (const [key, value] of attributes(node)) {
    const short = local(key);
    const target = external && key === 'Target';
    if (!value || key.startsWith('xmlns') || name === 'definedName') continue;
    if (!target && !wordy.has(short) && !(short === 'val' && wordyValue.has(name))) continue;
    const text = target ? percentDecoded(value) : value;
    units.push({
      pieces: [
        {
          value: text,
          // A link with something hidden in it leads nowhere rather than to a broken address.
          write: (next) => set(node, key, target ? nowhere : next),
        },
      ],
      where: target ? 'Links' : 'Descriptions',
      shown: target ? value !== nowhere : shownAttributes.has(short),
    });
  }
  for (const entry of elements(node)) attributeUnits(entry, units);
}

interface Loaded {
  parts: Parts;
  trees: Map<string, Element>;
}
const isXml = (name: string) => /\.(?:xml|rels|vml)$/i.test(name);
function load(data: Uint8Array): Loaded {
  const parts = unpack(data);
  const trees = new Map<string, Element>();
  for (const [name, bytes] of Object.entries(parts))
    if (isXml(name)) {
      const xml =
        bytes[0] === 0xff && bytes[1] === 0xfe
          ? new TextDecoder('utf-16le').decode(bytes).replace(/encoding="UTF-16"/i, '')
          : strFromU8(bytes);
      trees.set(name, parse(xml));
    }
  return { parts, trees };
}
function pack({ parts, trees }: Loaded): Uint8Array {
  for (const [name, tree] of trees) parts[name] = strToU8(written(tree));
  return zipSync(parts, { level: 1 });
}

const kept: Readonly<Record<'docx' | 'xlsx', RegExp>> = {
  docx: /^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:core|app)\.xml|word\/(?:_rels\/[^/]+\.rels|(?:document|styles|stylesWithEffects|numbering|settings|fontTable|webSettings|footnotes|endnotes|comments|commentsExtended|commentsIds|header\d*|footer\d*)\.xml|(?:theme|media|fonts|charts|diagrams|drawings)\/.+))$/,
  xlsx: /^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:core|app)\.xml|xl\/(?:_rels\/[^/]+\.rels|(?:workbook|styles|sharedStrings|metadata|comments\d*)\.xml|(?:worksheets|chartsheets|theme|media|drawings|charts|diagrams|tables|comments|externalLinks)\/.+))$/,
};
const embedded = /\/(?:embeddings|package)\/|\.(?:bin|docx|xlsx|pptx)$/i;

const ownerOf = (rels: string) => rels.replace(/(^|\/)_rels\/([^/]*)\.rels$/, '$1$2');
function resolve(owner: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const path = owner.split('/').slice(0, -1);
  for (const step of target.split('/'))
    if (step === '..') path.pop();
    else if (step !== '.') path.push(step);
  return path.join('/');
}
/** Elements that would be left empty, which Office does not accept. */
const containers = new Set([
  'pivotCaches',
  'oleObjects',
  'controls',
  'externalReferences',
  'tableParts',
]);

/** Leaves out everything that could hold a value out of sight. */
function clean(loaded: Loaded, kind: 'docx' | 'xlsx'): void {
  const { parts, trees } = loaded;
  for (const name of Object.keys(parts))
    if (!kept[kind].test(name) || embedded.test(name)) {
      delete parts[name];
      trees.delete(name);
    }
  for (const [name, tree] of trees) {
    if (!name.endsWith('.rels')) continue;
    const owner = ownerOf(name);
    const gone = new Set<string>();
    prune(tree, (entry) => {
      if (local(entry.name) !== 'Relationship') return false;
      const target = get(entry, 'Target') ?? '';
      const type = get(entry, 'Type') ?? '';
      if (get(entry, 'TargetMode') === 'External') {
        // A path to a file names the folders of the person.
        if (/attachedTemplate$/.test(type)) return (gone.add(get(entry, 'Id') ?? ''), true);
        if (!/^(?:https?|mailto|tel):/i.test(target)) set(entry, 'Target', nowhere);
        return false;
      }
      if (parts[resolve(owner, target.split('#')[0]!)] || target.startsWith('#')) return false;
      gone.add(get(entry, 'Id') ?? '');
      return true;
    });
    const source = trees.get(owner);
    if (!source || !gone.size) continue;
    const points = (entry: Element) =>
      attributes(entry).some(
        ([key, value]) => /^(?:r|relationships):/.test(key) && gone.has(value),
      );
    for (const entry of descendants(source, 'pageSetup'))
      if (points(entry)) set(entry, 'r:id', undefined);
    prune(source, points);
    prune(source, (entry) => containers.has(local(entry.name)) && !elements(entry).length);
  }
  const types = trees.get('[Content_Types].xml');
  if (types)
    prune(types, (entry) => {
      const part = get(entry, 'PartName');
      return !!part && !parts[part.slice(1)];
    });

  const core = trees.get('docProps/core.xml');
  for (const root of core ? elements(core) : []) root.children = [];
  const app = trees.get('docProps/app.xml');
  if (app)
    prune(app, (entry) =>
      [
        'Company',
        'Manager',
        'Template',
        'HyperlinkBase',
        'HLinks',
        'TitlesOfParts',
        'HeadingPairs',
      ].includes(local(entry.name)),
    );
  for (const tree of trees.values()) {
    // The folder the file was saved in and who had it open name the person.
    prune(tree, (entry) => ['absPath', 'fileSharing'].includes(local(entry.name)));
    for (const entry of descendants(tree, 'comment'))
      for (const [key] of attributes(entry)) {
        if (local(key) === 'author') set(entry, key, 'Author');
        if (local(key) === 'initials') set(entry, key, 'A');
      }
    for (const list of descendants(tree, 'authors'))
      for (const entry of elements(list)) setText(entry, 'Author');
    let pictures = 0;
    for (const name of ['docPr', 'cNvPr'])
      for (const entry of descendants(tree, name)) set(entry, 'name', `Picture ${++pictures}`);
  }
  if (kind === 'docx') for (const tree of trees.values()) acceptChanges(tree);
  else blankUnused(loaded);
  for (const [name, bytes] of Object.entries(parts))
    if (!isXml(name)) parts[name] = stripPicture(bytes);
}

const removed = new Set([
  'del',
  'moveFrom',
  'rPrChange',
  'pPrChange',
  'sectPrChange',
  'tblPrChange',
  'tblPrExChange',
  'trPrChange',
  'tcPrChange',
  'tblGridChange',
  'numberingChange',
  'cellDel',
  'cellIns',
  'cellMerge',
  'moveFromRangeStart',
  'moveFromRangeEnd',
  'moveToRangeStart',
  'moveToRangeEnd',
  'permStart',
  'permEnd',
  'docVars',
  'mailMerge',
  'attachedTemplate',
  'dataBinding',
  'fldData',
]);
/** The copy has no history: what was taken out is gone and what was put in is simply there. */
function acceptChanges(tree: Element): void {
  prune(tree, (entry) => {
    if (!entry.name.startsWith('w:') && !entry.name.startsWith('w15:')) return false;
    const name = local(entry.name);
    // A deleted row is marked inside it.
    const properties = name === 'tr' && child(entry, 'trPr');
    return removed.has(name) || !!(properties && child(properties, 'del'));
  });
  const unwrap = (node: Element) => {
    node.children = node.children.flatMap((entry) => {
      if (!isElement(entry)) return [entry];
      unwrap(entry);
      return entry.name === 'w:ins' || entry.name === 'w:moveTo' ? entry.children : [entry];
    });
  };
  unwrap(tree);
  for (const entry of descendants(tree, 'delText')) entry.name = 'w:t';
}

const sheetPart = /^xl\/worksheets\/[^/]+\.xml$/;
const cellsOf = (tree: Element) =>
  descendants(tree, 'sheetData').flatMap((data) => descendants(data, 'c'));
/** Words no cell uses any more would stay in the file unseen. */
function blankUnused({ trees }: Loaded): void {
  const used = new Set<number>();
  for (const [name, tree] of trees)
    if (sheetPart.test(name))
      for (const cell of cellsOf(tree))
        if (get(cell, 't') === 's') used.add(Number(inner(child(cell, 'v') ?? cell)));
  const shared = trees.get('xl/sharedStrings.xml');
  if (!shared) return;
  descendants(shared, 'si').forEach((entry, index) => {
    if (used.has(index)) return;
    entry.open = entry.open.replace(/\/?>$/, '>');
    entry.close = `</${entry.name}>`;
    entry.children = [];
  });
}

function stripPicture(bytes: Uint8Array): Uint8Array {
  const pieces: Uint8Array[] = [];
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    pieces.push(bytes.subarray(0, 2));
    let at = 2;
    while (bytes[at] === 0xff && bytes[at + 1] !== 0xda) {
      const end = at + 2 + bytes[at + 2]! * 256 + bytes[at + 3]!;
      // Camera notes and captions.
      if (![0xe1, 0xed, 0xfe].includes(bytes[at + 1]!)) pieces.push(bytes.subarray(at, end));
      at = end;
    }
    pieces.push(bytes.subarray(at));
  } else if (bytes[0] === 0x89 && bytes[1] === 0x50) {
    pieces.push(bytes.subarray(0, 8));
    for (let at = 8; at + 12 <= bytes.length; ) {
      const size = new DataView(bytes.buffer, bytes.byteOffset + at).getUint32(0);
      const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
      if (!['tEXt', 'zTXt', 'iTXt', 'eXIf'].includes(type))
        pieces.push(bytes.subarray(at, at + 12 + size));
      at += 12 + size;
    }
  } else return bytes;
  const whole = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.length, 0));
  let at = 0;
  for (const piece of pieces) {
    whole.set(piece, at);
    at += piece.length;
  }
  return whole;
}

const docxParts: [RegExp, string][] = [
  [/^word\/header\d*\.xml$/, 'Header'],
  [/^word\/document\.xml$/, 'Text'],
  [/^word\/footer\d*\.xml$/, 'Footer'],
  [/^word\/(?:footnotes|endnotes)\.xml$/, 'Footnotes'],
  [/^word\/comments\.xml$/, 'Comments'],
  [/^word\/(?:charts|diagrams|drawings)\/.+\.xml$/, 'Charts and drawings'],
];
const inOrder = (names: string[]) =>
  names.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

function docxUnits({ trees }: Loaded): Unit[] {
  const units: Unit[] = [];
  const names = inOrder([...trees.keys()]);
  for (const [pattern, where] of docxParts)
    for (const name of names.filter((entry) => pattern.test(entry)))
      walk(trees.get(name)!, { where, shown: true, units });
  for (const name of names)
    if (!docxParts.some(([pattern]) => pattern.test(name)) && !looks.test(name)) {
      // Settings and properties hold no text of the document.
      walk(trees.get(name)!, { where: 'Other', shown: false, units });
    }
  for (const name of names) if (!looks.test(name)) attributeUnits(trees.get(name)!, units);
  return units;
}

interface SheetName {
  name: string;
  part: string;
  element: Element;
}
function sheetsOf({ trees }: Loaded): SheetName[] {
  const book = trees.get('xl/workbook.xml');
  const links = trees.get('xl/_rels/workbook.xml.rels');
  if (!book || !links) throw new Error(unreadable);
  const targets = new Map(
    descendants(links, 'Relationship').map((entry) => [
      get(entry, 'Id'),
      resolve('xl/workbook.xml', get(entry, 'Target') ?? ''),
    ]),
  );
  return descendants(book, 'sheet').map((element) => ({
    element,
    name: get(element, 'name') ?? '',
    part: targets.get(get(element, 'r:id')) ?? '',
  }));
}

/** Which styles show a number as a day. */
function dateStyles(tree: Element | undefined): Set<number> {
  const found = new Set<number>();
  if (!tree) return found;
  const codes = new Map(
    descendants(tree, 'numFmt').map((entry) => [
      Number(get(entry, 'numFmtId')),
      (get(entry, 'formatCode') ?? '').replace(/"[^"]*"|\\.|\[[^\]]*\]/g, ''),
    ]),
  );
  descendants(tree, 'cellXfs')
    .flatMap((list) => elements(list))
    .forEach((entry, index) => {
      const id = Number(get(entry, 'numFmtId') ?? 0);
      if ((id >= 14 && id <= 17) || id === 22 || /[yd]/i.test(codes.get(id) ?? ''))
        found.add(index);
    });
  return found;
}
/** A number as the person reads it, as far as a value can be told from it. */
function numberText(value: string, date: boolean, label: string): string {
  const number = Number(value);
  if (!Number.isFinite(number)) return value;
  if (date && number > 60 && number < 80_000)
    return new Date(Date.UTC(1899, 11, 30) + Math.floor(number) * 86_400_000)
      .toISOString()
      .slice(0, 10);
  const whole = Number.isSafeInteger(number) ? String(number) : value;
  // A sheet drops the zero a PESEL can start with.
  return /pesel/i.test(label) ? whole.padStart(11, '0') : whole;
}

function sheetUnits(loaded: Loaded): Unit[] {
  const { trees } = loaded;
  const shared = descendants(
    trees.get('xl/sharedStrings.xml') ?? { name: '', open: '', close: '', children: [] },
    'si',
  );
  // The words of a cell, plain or in runs, without the reading aids of Japanese.
  const sharedText = shared.map((entry) =>
    elements(entry)
      .flatMap((item) => (local(item.name) === 'r' ? elements(item) : [item]))
      .filter((item) => local(item.name) === 't')
      .map(inner)
      .join(''),
  );
  const dates = dateStyles(trees.get('xl/styles.xml'));
  const units: Unit[] = [];
  const sheets = sheetsOf(loaded);
  const read = new Set<string>(['xl/sharedStrings.xml']);
  let line = 0;
  for (const { name, part, element } of sheets) {
    units.push({
      pieces: [{ value: name, write: (next) => set(element, 'name', next) }],
      where: 'Sheet names',
      shown: true,
    });
    const tree = trees.get(part);
    if (!tree || !sheetPart.test(part)) continue;
    read.add(part);
    const where = 'Sheet ' + name;
    const heads = new Map<string, string>();
    for (const row of descendants(tree, 'row')) {
      line++;
      let before = { column: '', text: '' };
      for (const cell of elements(row).filter((entry) => local(entry.name) === 'c')) {
        const column = (get(cell, 'r') ?? '').replace(/\d+/g, '');
        const type = get(cell, 't') ?? 'n';
        const stored = child(cell, 'v');
        const formula = child(cell, 'f');
        const label = `${before.text} ${heads.get(column) ?? ''}`.trim();
        const base = { where, row: line, shown: true, ...(label ? { label } : {}) };
        let text = '';
        if (formula) {
          if (inner(formula))
            units.push({
              pieces: [textPiece(formula)],
              where: 'Formulas',
              shown: inner(formula).includes('"'),
              formula: true,
            });
        } else if (type === 'inlineStr') {
          const own: Unit[] = [];
          walk(child(cell, 'is') ?? cell, { where, shown: true, units: own }, label);
          units.push(...own.map((unit) => ({ ...unit, row: line })));
          text = own.map(joined).join('');
        } else if (stored && type === 's') {
          text = sharedText[Number(inner(stored))] ?? '';
          if (text) units.push({ ...base, pieces: [{ value: text }] });
        } else if (stored && (type === 'str' || type === 'd')) {
          text = inner(stored);
          units.push({ ...base, pieces: [textPiece(stored)] });
        } else if (stored && type === 'n') {
          text = numberText(inner(stored), dates.has(Number(get(cell, 's') ?? 0)), label);
          units.push({
            ...base,
            pieces: [
              {
                value: text,
                write(next) {
                  set(cell, 't', 'inlineStr');
                  cell.children = parse(
                    `<${cell.name.replace(/c$/, 'is')}><${cell.name.replace(/c$/, 't')}>${escape(next)}</${cell.name.replace(/c$/, 't')}></${cell.name.replace(/c$/, 'is')}>`,
                  ).children;
                },
              },
            ],
          });
        }
        if (text && !heads.has(column) && Number.isNaN(Number(text))) heads.set(column, text);
        before = { column, text };
      }
    }
    // What stands on the sheet beside its cells.
    for (const entry of elements(tree).flatMap(elements))
      if (local(entry.name) !== 'sheetData')
        walk(entry, { where: 'Headers, footers and lists', shown: true, units });
  }
  for (const entry of shared) {
    const own: Unit[] = [];
    walk(entry, { where: '', shown: false, units: own });
    units.push(...own);
  }
  const names = inOrder([...trees.keys()]);
  for (const name of names) {
    if (read.has(name) || looks.test(name)) continue;
    const where = /comments/.test(name)
      ? 'Comments'
      : /(?:charts|drawings|diagrams|tables)\//.test(name)
        ? 'Charts and drawings'
        : '';
    walk(trees.get(name)!, { where: where || 'Other', shown: !!where, units });
  }
  for (const name of names)
    if (!looks.test(name) && name !== 'xl/workbook.xml') attributeUnits(trees.get(name)!, units);
  return units;
}

/** New names for sheets, and the addresses in formulas that go with them. */
function renameSheets(loaded: Loaded, swaps: readonly Swap[]): void {
  const sheets = sheetsOf(loaded);
  const taken = new Set(sheets.map(({ name }) => name.toLowerCase()));
  const moves: { sheet: string; name: string; element: Element }[] = [];
  for (const { name, element } of sheets) {
    const unit: Unit = { pieces: [{ value: name }], where: '', shown: false };
    const hits = findHits(name, swaps);
    if (!hits.length) continue;
    let next = '';
    unit.pieces[0]!.write = (value) => (next = value);
    apply(unit, hits);
    const base = next.replace(/[[\]:*?/\\]/g, ' ').slice(0, 27);
    let made = base;
    for (let count = 2; taken.has(made.toLowerCase()); count++) made = `${base} ${count}`;
    taken.add(made.toLowerCase());
    moves.push({ sheet: name, name: made, element });
  }
  if (!moves.length) return;
  const moved = (formula: string) =>
    moves.reduce((value, move) => moveFormula(value, '', move), formula);
  const visitFormulas = (node: Element) => {
    if (formulas.has(local(node.name)) && inner(node)) setText(node, moved(inner(node)));
    const location = local(node.name) === 'hyperlink' ? get(node, 'location') : undefined;
    if (location) set(node, 'location', moved(location));
    elements(node).forEach(visitFormulas);
  };
  for (const tree of loaded.trees.values()) visitFormulas(tree);
  for (const { element, name } of moves) set(element, 'name', name);
}

/** What a formula last gave can hold a value, so it is worked out again. */
function dropResults({ trees }: Loaded): void {
  for (const [name, tree] of trees) {
    for (const data of descendants(tree, 'sheetDataSet')) data.children = [];
    if (!sheetPart.test(name)) continue;
    for (const cell of cellsOf(tree)) {
      if (!child(cell, 'f')) continue;
      set(cell, 't', undefined);
      cell.children = cell.children.filter(
        (entry) => !isElement(entry) || local(entry.name) !== 'v',
      );
    }
  }
  const book = trees.get('xl/workbook.xml');
  if (!book) return;
  for (const calc of descendants(book, 'calcPr')) set(calc, 'fullCalcOnLoad', '1');
}

function rewrite(
  loaded: Loaded,
  kind: 'docx' | 'xlsx',
  swaps: readonly Swap[],
  find: (text: string) => Hit[] = (text) => findHits(text, swaps),
): void {
  if (kind === 'xlsx') {
    dropResults(loaded);
    renameSheets(loaded, swaps);
  }
  for (const unit of kind === 'docx' ? docxUnits(loaded) : sheetUnits(loaded)) {
    const text = joined(unit);
    let hits = find(text);
    if (!hits.length) continue;
    // Outside its quotes a formula takes words only as a text of their own.
    if (unit.formula)
      hits = hits.map((hit) =>
        (text.slice(0, hit.start).split('"').length - 1) % 2 ? hit : { ...hit, to: `"${hit.to}"` },
      );
    apply(unit, hits);
  }
}

/**
 * Looks at the finished file once more, also past what the rewriting knows about. Anything left
 * means that no copy is made.
 */
function check(
  data: Uint8Array,
  kind: 'docx' | 'xlsx',
  swaps: readonly Swap[],
  long: readonly Swap[],
): void {
  const loaded = load(data);
  const found = (text: string) => findHits(text, swaps).length > 0;
  const units = kind === 'docx' ? docxUnits(loaded) : sheetUnits(loaded);
  if (units.some((unit) => found(joined(unit)))) throw new Error(stopped);
  const anywhere = (text: string) => findHits(text, long).length > 0;
  for (const [name, bytes] of Object.entries(loaded.parts)) {
    if (found(name)) throw new Error(stopped);
    const tree = loaded.trees.get(name);
    if (!tree) {
      const views = ['latin1', 'utf-8', 'utf-16le'].map((code) =>
        new TextDecoder(code).decode(bytes),
      );
      if (views.some(anywhere)) throw new Error(stopped);
      continue;
    }
    if (looks.test(name)) continue;
    if (anywhere(inner(tree))) throw new Error(stopped);
    const nodes = [tree];
    for (const node of nodes) {
      nodes.push(...elements(node));
      if (attributes(node).some(([, value]) => anywhere(percentDecoded(value))))
        throw new Error(stopped);
    }
  }
}

const csvText = (data: Uint8Array) => (decodeText(data, true) ?? '').replace(/^\ufeff/, '');
function csvUnits(data: Uint8Array): FileUnit[] {
  const rows = csvRows(csvText(data), 100_000);
  const heads = rows[0] ?? [];
  return rows.flatMap((row, y) =>
    row.flatMap((text, x) => {
      if (!text) return [];
      const label = `${row[x - 1] ?? ''} ${y ? (heads[x] ?? '') : ''}`.trim();
      return [{ text, where: 'Cells', row: y, ...(label ? { label } : {}) }];
    }),
  );
}
function csvRewrite(
  data: Uint8Array,
  swaps: readonly Swap[],
  find: (text: string) => Hit[] = (text) => findHits(text, swaps),
): Uint8Array {
  let text = csvText(data);
  for (const hit of find(text).reverse())
    text = text.slice(0, hit.start) + hit.to.replace(/"/g, '""') + text.slice(hit.end);
  return strToU8('\ufeff' + text);
}

/** The text of a file as the review shows it and the rules read it. */
export function readUnits(data: Uint8Array, kind: OfficeKind): FileUnit[] {
  if (kind === 'csv') return csvUnits(data);
  const loaded = load(data);
  // What the copy leaves out is not offered for review.
  clean(loaded, kind);
  return (kind === 'docx' ? docxUnits(loaded) : sheetUnits(loaded))
    .filter((unit) => unit.shown && joined(unit).trim())
    .map((unit) => ({
      text: joined(unit),
      where: unit.where,
      ...(unit.label ? { label: unit.label } : {}),
      ...(unit.row === undefined ? {} : { row: unit.row }),
    }));
}

/** A copy of the file with nothing hidden left inside. */
export function hideInFile(
  data: Uint8Array,
  kind: OfficeKind,
  candidates: readonly Candidate[],
): Uint8Array {
  const swaps = hideSwaps(candidates);
  if (kind === 'csv') {
    const made = csvRewrite(data, swaps);
    if (findHits(csvText(made), swaps).length) throw new Error(stopped);
    return made;
  }
  const loaded = load(data);
  clean(loaded, kind);
  rewrite(loaded, kind, swaps);
  const made = pack(loaded);
  // Short values stand by chance among the numbers of the markup.
  const long = hideSwaps(candidates.filter(({ value }) => value.length >= 5));
  check(made, kind, swaps, long);
  return made;
}

/** A copy with the real values where their replacements stand. */
export function restoreInFile(
  data: Uint8Array,
  kind: OfficeKind,
  table: readonly HiddenEntry[],
): Uint8Array {
  const swaps = restoreSwaps(table);
  if (kind === 'csv') return csvRewrite(data, swaps, restorer(table));
  const loaded = load(data);
  rewrite(loaded, kind, swaps, restorer(table));
  return pack(loaded);
}

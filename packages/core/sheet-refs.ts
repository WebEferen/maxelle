export const maxRows = 1_048_576;
export const maxColumns = 16_384;

/** Both count from zero. */
export interface CellSpot {
  row: number;
  col: number;
}
export interface Area {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

export function columnName(col: number): string {
  let name = '';
  for (let rest = col + 1; rest > 0; rest = Math.floor((rest - 1) / 26))
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  return name;
}
export const columnNumber = (name: string): number =>
  [...name.toUpperCase()].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
export const spotName = (row: number, col: number): string => columnName(col) + (row + 1);
export const areaName = ({ top, left, bottom, right }: Area): string =>
  top === bottom && left === right
    ? spotName(top, left)
    : `${spotName(top, left)}:${spotName(bottom, right)}`;

export function parseSpot(text: string): CellSpot | undefined {
  const [, letters, digits] = /^\$?([a-z]{1,3})\$?(\d{1,7})$/i.exec(text.trim()) ?? [];
  if (!letters || !digits) return undefined;
  const spot = { row: Number(digits) - 1, col: columnNumber(letters) };
  return spot.row >= 0 && spot.row < maxRows && spot.col < maxColumns ? spot : undefined;
}
export function parseArea(text: string): Area | undefined {
  const [first = '', second = first, more] = text.split(':');
  const from = parseSpot(first);
  const to = parseSpot(second);
  if (!from || !to || more !== undefined) return undefined;
  return {
    top: Math.min(from.row, to.row),
    left: Math.min(from.col, to.col),
    bottom: Math.max(from.row, to.row),
    right: Math.max(from.col, to.col),
  };
}

/** Rows or columns that came (count above zero) or went, on one sheet. */
export interface Shift {
  sheet: string;
  axis: 'row' | 'col';
  at: number;
  count: number;
}
/** A sheet with a new name, or gone when there is none. */
export interface Renamed {
  sheet: string;
  name?: string;
}
export type Move = Shift | Renamed;

// Text in quotes is matched first, so that nothing inside it is taken for an address.
const reference =
  /"(?:[^"]|"")*"|(?<![\w.$!'])((?:'(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?(\$?[a-z]{1,3}\$?\d{1,7}(?::\$?[a-z]{1,3}\$?\d{1,7})?|\$?[a-z]{1,3}:\$?[a-z]{1,3}|\$?\d{1,7}:\$?\d{1,7})(?![\p{L}\p{N}_(!])/giu;

const unquoted = (prefix: string) => prefix.slice(0, -1).replace(/^'|'$/g, '').replace(/''/g, "'");
export const quotedSheet = (name: string): string =>
  /^[\p{L}_][\p{L}\p{N}_]*$/u.test(name) && !parseSpot(name)
    ? name
    : `'${name.replace(/'/g, "''")}'`;

interface Part {
  col: number | undefined;
  row: number | undefined;
  fixedCol: string;
  fixedRow: string;
}
function part(text: string): Part {
  const [, fixedCol = '', letters = '', fixedRow = '', digits = ''] =
    /^(\$?)([a-z]*)(\$?)(\d*)$/i.exec(text) ?? [];
  // In "$3" the sign belongs to the row.
  const rowOnly = !letters;
  return {
    col: letters ? columnNumber(letters) : undefined,
    row: digits ? Number(digits) - 1 : undefined,
    fixedCol: rowOnly ? '' : fixedCol,
    fixedRow: rowOnly ? fixedCol || fixedRow : fixedRow,
  };
}
const written = ({ col, row, fixedCol, fixedRow }: Part) =>
  (col === undefined ? '' : fixedCol + columnName(col)) +
  (row === undefined ? '' : fixedRow + (row + 1));
const inside = ({ col, row }: Part) =>
  (col === undefined || (col >= 0 && col < maxColumns)) &&
  (row === undefined || (row >= 0 && row < maxRows));

function eachReference(
  formula: string,
  change: (sheet: string | undefined, parts: Part[]) => { prefix?: string; parts?: Part[] },
): string {
  return formula.replace(reference, (whole, prefix: string | undefined, address?: string) => {
    if (address === undefined) return whole;
    const next = change(
      prefix === undefined ? undefined : unquoted(prefix),
      address.split(':').map(part),
    );
    if (!next.parts || !next.parts.every(inside)) return '#REF!';
    return (next.prefix ?? prefix ?? '') + next.parts.map(written).join(':');
  });
}

/** Where a cell or a range lands after rows or columns came or went. Undefined when all of it went. */
export function shiftSpan(
  first: number,
  last: number,
  at: number,
  count: number,
): [number, number] | undefined {
  if (count >= 0) return [first >= at ? first + count : first, last >= at ? last + count : last];
  const end = at - count;
  const start = first < at ? first : first < end ? at : first + count;
  const stop = last < at ? last : last < end ? at - 1 : last + count;
  return stop < start ? undefined : [start, stop];
}

/** The formula as it reads after a move. `own` is the sheet the formula is on. */
export function moveFormula(formula: string, own: string, move: Move): string {
  const same = (name: string) => name.toLowerCase() === move.sheet.toLowerCase();
  return eachReference(formula, (sheet, parts) => {
    if (!('axis' in move)) {
      if (sheet === undefined || !same(sheet)) return { parts };
      return move.name === undefined ? {} : { prefix: quotedSheet(move.name) + '!', parts };
    }
    if (!same(sheet ?? own)) return { parts };
    const key = move.axis;
    const [first, last = first] = parts;
    if (first![key] === undefined) return { parts };
    const span = shiftSpan(first![key]!, last![key]!, move.at, move.count);
    if (!span) return {};
    return { parts: parts.map((item, index) => ({ ...item, [key]: span[index] })) };
  });
}

/** The formula of a total, reaching over rows that came right under the last row of its range. */
export const stretchFormula = (
  formula: string,
  own: string,
  sheet: string,
  col: number,
  last: number,
  count: number,
): string =>
  eachReference(formula, (named, parts) => {
    const [from, to] = parts;
    const covers =
      (named ?? own).toLowerCase() === sheet.toLowerCase() &&
      from?.row !== undefined &&
      from.col !== undefined &&
      to?.col !== undefined &&
      to.row === last &&
      from.col <= col &&
      to.col >= col;
    return { parts: covers ? [from, { ...to, row: last + count }] : parts };
  });

/** The formula copied this far away. Addresses with $ stay. */
export const offsetFormula = (formula: string, rows: number, cols: number): string =>
  eachReference(formula, (_, parts) => ({
    parts: parts.map((item) => ({
      ...item,
      row: item.row === undefined || item.fixedRow ? item.row : item.row + rows,
      col: item.col === undefined || item.fixedCol ? item.col : item.col + cols,
    })),
  }));

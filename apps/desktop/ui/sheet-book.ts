import {
  columnName,
  maxColumns,
  maxRows,
  moveFormula,
  parseArea,
  shiftSpan,
  type Look,
  type Move,
  type NumberFormat,
} from '@maxelle/core';

export type Value = string | number | boolean;
export interface Fault {
  error: string;
}
export interface Cell {
  /** For a formula, what it gave when the file was last saved. */
  value?: Value | Fault;
  formula?: string;
  bold?: boolean;
  italic?: boolean;
  format?: NumberFormat;
  /** The style in the file it came from. */
  xf?: number;
  /** The element in the file, kept while nobody writes in the cell. */
  raw?: string;
  /** The range of an array formula. */
  array?: string;
  /** When the person last wrote here. */
  rev?: number;
}
export interface Sheet {
  readonly id: number;
  name: string;
  cells: Map<number, Cell>;
  /** Widths in pixels of the columns that have their own. */
  widths: Map<number, number>;
  /** What the file says about a row, like its height. */
  rowNotes: Map<number, string>;
  /** Its place in the file it came from. */
  part?: string;
  /** Different from the file, so it is written again. */
  dirty: boolean;
  resized: boolean;
}

export const keyOf = (row: number, col: number): number => row * maxColumns + col;
export const rowOf = (key: number): number => Math.floor(key / maxColumns);
export const colOf = (key: number): number => key % maxColumns;
export const isFault = (value: unknown): value is Fault =>
  typeof value === 'object' && value !== null && 'error' in value;
export const filled = (cell: Cell | undefined): boolean =>
  !!cell && (cell.formula !== undefined || (cell.value !== undefined && cell.value !== ''));

const dayZero = Date.UTC(1899, 11, 30);
export const dateOfSerial = (serial: number): string => {
  const date = new Date(dayZero + Math.round(serial * 86_400_000));
  return Number.isNaN(date.getTime()) ? String(serial) : date.toISOString().slice(0, 10);
};

const plainNumber = /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)?(?:\.\d+)?(?:e[+-]?\d+)?$/i;

/** What typed or brought text means. Only the person and an agent can make a formula. */
export function readInput(
  text: string,
  { formulas = false, decimalComma = false } = {},
): Pick<Cell, 'value' | 'formula' | 'format'> {
  if (formulas && text.startsWith('=') && text.length > 1) return { formula: text.slice(1) };
  if (formulas && text.startsWith("'")) return { value: text.slice(1) };
  const trimmed = text.trim();
  if (!trimmed) return text ? { value: text } : {};
  const percent = trimmed.endsWith('%');
  let digits = percent ? trimmed.slice(0, -1).trim() : trimmed;
  if (decimalComma && /^[+-]?\d+,\d+$/.test(digits)) digits = digits.replace(',', '.');
  // A code like 007 keeps its zeros.
  if (plainNumber.test(digits) && /\d/.test(digits) && !/^[+-]?0\d/.test(digits)) {
    const number = Number(digits.replaceAll(',', ''));
    if (Number.isFinite(number))
      return percent ? { value: number / 100, format: 'percent' } : { value: number };
  }
  const [, year, month, day] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(trimmed) ?? [];
  if (year && month && day) {
    const serial = (Date.UTC(+year, +month - 1, +day) - dayZero) / 86_400_000;
    if (dateOfSerial(serial) === trimmed && serial > 60) return { value: serial, format: 'date' };
  }
  if (/^(true|false)$/i.test(trimmed)) return { value: trimmed.toLowerCase() === 'true' };
  return { value: text };
}

export function displayed(
  value: Value | Fault | undefined,
  format: NumberFormat = 'plain',
): string {
  if (value === undefined) return '';
  if (isFault(value)) return value.error;
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'string') return value;
  if (format === 'date') return dateOfSerial(value);
  if (format === 'amount')
    return value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (format === 'percent') return `${Number((value * 100).toFixed(2))}%`;
  return String(Number(value.toPrecision(11)));
}

/** What the formula bar shows. Read back, it gives the same cell. */
export function inputText(cell: Cell | undefined): string {
  if (!cell) return '';
  if (cell.formula !== undefined) return '=' + cell.formula;
  const { value, format } = cell;
  if (value === undefined) return '';
  if (typeof value === 'number') {
    if (format === 'date' && Number.isInteger(value)) return dateOfSerial(value);
    return format === 'percent' ? `${Number((value * 100).toPrecision(15))}%` : String(value);
  }
  if (typeof value !== 'string') return displayed(value);
  return value.startsWith("'") || value.startsWith('=') || readInput(value).value !== value
    ? "'" + value
    : value;
}

/** Works out formulas. It only reads the book. */
export interface Calculator {
  load(book: Book): void;
  update(book: Book, changed: Iterable<readonly [Sheet, number]>): void;
  value(sheet: number, row: number, col: number): Value | Fault | undefined;
  close(): void;
}

type CellStep = { sheet: Sheet; key: number; before: Cell | undefined; after: Cell | undefined };
type Step = CellStep | { undo(): void; redo(): void; move?: Move };
export interface Group {
  steps: Step[];
}
/** Rows or columns that came or went, for those who hold on to addresses. */
export interface Passed {
  sheet: number;
  axis: 'row' | 'col';
  at: number;
  count: number;
}

const mostSteps = 500;
export const mostCells = 1_000_000;

export class Book {
  sheets: Sheet[] = [];
  readonly names: { name: string; formula: string; sheet?: number }[] = [];
  /** The tables of the file, by the part that holds each, with the range it covers now. */
  readonly tables: { name: string; formula: string }[] = [];
  /** Every move since it was opened, undone ones too. */
  readonly journal: Passed[] = [];
  /** Counts every change. */
  revision = 0;
  #done: Group[] = [];
  #undone: Group[] = [];
  /** Moves of steps too old to take back. */
  #settled: Move[] = [];
  #open: Group | undefined;
  #nextId = 1;
  #calculator: Calculator | undefined;
  #stale = true;
  #waiting = new Map<number, [Sheet, number]>();

  newSheet(name: string, part?: string): Sheet {
    const sheet: Sheet = {
      id: this.#nextId++,
      name,
      cells: new Map(),
      widths: new Map(),
      rowNotes: new Map(),
      ...(part ? { part } : {}),
      dirty: !part,
      resized: false,
    };
    return sheet;
  }
  sheet(id: number): Sheet {
    const found = this.sheets.find((sheet) => sheet.id === id);
    if (!found) throw new Error('This sheet is no longer here.');
    return found;
  }
  sheetNamed(name: string): Sheet | undefined {
    return this.sheets.find((sheet) => sheet.name.toLowerCase() === name.toLowerCase());
  }
  cell(sheet: Sheet, row: number, col: number): Cell | undefined {
    return sheet.cells.get(keyOf(row, col));
  }
  /** The rows and columns that hold anything. */
  used(sheet: Sheet): { rows: number; cols: number } {
    let rows = 0;
    let cols = 0;
    for (const [key, cell] of sheet.cells) {
      if (!filled(cell)) continue;
      rows = Math.max(rows, rowOf(key) + 1);
      cols = Math.max(cols, colOf(key) + 1);
    }
    return { rows, cols };
  }

  use(calculator: Calculator): void {
    this.#calculator = calculator;
    this.#stale = true;
  }
  get calculates(): boolean {
    return !!this.#calculator;
  }
  get hasFormulas(): boolean {
    return this.sheets.some((sheet) => {
      for (const cell of sheet.cells.values()) if (cell.formula !== undefined) return true;
      return false;
    });
  }
  value(sheet: Sheet, row: number, col: number): Value | Fault | undefined {
    const cell = this.cell(sheet, row, col);
    if (cell?.formula === undefined) return cell?.value;
    const calculator = this.#calculator;
    if (!calculator) return cell.value;
    if (this.#stale) calculator.load(this);
    else if (this.#waiting.size) calculator.update(this, this.#waiting.values());
    this.#stale = false;
    this.#waiting.clear();
    const value = calculator.value(this.sheets.indexOf(sheet), row, col);
    // A function it does not know, or a link to another file, keeps what the file says,
    // until somebody writes the cell.
    return isFault(value) &&
      cell.raw !== undefined &&
      (/^#(NAME|ERROR|N\/IMPL)/.test(value.error) || cell.formula.includes('['))
      ? cell.value
      : value;
  }
  /** Works out the formulas now, so the first one drawn does not wait for all of them. */
  settle(): void {
    for (const sheet of this.sheets)
      for (const [key, cell] of sheet.cells)
        if (cell.formula !== undefined) return void this.value(sheet, rowOf(key), colOf(key));
  }
  close(): void {
    this.#calculator?.close();
    this.#calculator = undefined;
  }

  /** Changes inside `work` are one step to undo. A given group takes more changes later. */
  step(work: () => void, group: Group = { steps: [] }): Group {
    const outer = this.#open;
    this.#open = group;
    try {
      work();
    } finally {
      this.#open = outer;
      if (group.steps.length && !this.#done.includes(group)) {
        this.#done.push(group);
        while (this.#done.length > mostSteps)
          for (const step of this.#done.shift()!.steps)
            if ('move' in step && step.move) this.#settled.push(step.move);
      }
    }
    return group;
  }
  #record(step: Step): void {
    this.revision++;
    this.#undone = [];
    if (this.#open) this.#open.steps.push(step);
    else this.step(() => this.#open!.steps.push(step));
  }

  #put(sheet: Sheet, key: number, cell: Cell | undefined): void {
    if (cell) sheet.cells.set(key, cell);
    else sheet.cells.delete(key);
    sheet.dirty = true;
    this.#waiting.set(sheet.id * maxRows * maxColumns + key, [sheet, key]);
  }
  set(sheet: Sheet, row: number, col: number, after: Cell | undefined): void {
    if (row < 0 || col < 0 || row >= maxRows || col >= maxColumns) return;
    const key = keyOf(row, col);
    const before = sheet.cells.get(key);
    if (!before && !after) return;
    if (!before && sheet.cells.size >= mostCells)
      throw new Error('This spreadsheet is too large to add more cells.');
    this.#put(sheet, key, after);
    this.#record({ sheet, key, before, after });
  }
  /** New content in the look the cell already has. */
  write(
    sheet: Sheet,
    row: number,
    col: number,
    content: Pick<Cell, 'value' | 'formula' | 'format'>,
    rev?: number,
  ): void {
    const { bold, italic, format, xf, rev: known } = this.cell(sheet, row, col) ?? {};
    const next: Cell = {
      ...content,
      ...(bold ? { bold } : {}),
      ...(italic ? { italic } : {}),
      ...(xf === undefined ? {} : { xf }),
      ...(rev === undefined ? (known === undefined ? {} : { rev: known }) : { rev }),
    };
    const own = format && format !== 'plain' ? format : content.format;
    if (own) next.format = own;
    this.set(sheet, row, col, Object.keys(next).length ? next : undefined);
  }
  look(sheet: Sheet, row: number, col: number, look: Look, rev?: number): void {
    const before = this.cell(sheet, row, col);
    const rest: Cell = { ...before };
    delete rest.raw;
    const next: Cell = { ...rest, ...look, ...(rev === undefined ? {} : { rev }) };
    if (!next.bold) delete next.bold;
    if (!next.italic) delete next.italic;
    if (next.format === 'plain') delete next.format;
    if (
      (before?.bold ?? false) === (next.bold ?? false) &&
      (before?.italic ?? false) === (next.italic ?? false) &&
      (before?.format ?? 'plain') === (next.format ?? 'plain')
    )
      return;
    this.set(sheet, row, col, next);
  }

  width(sheet: Sheet, col: number, pixels: number): void {
    const before = sheet.widths.get(col);
    const put = (width: number | undefined) => {
      if (width === undefined) sheet.widths.delete(col);
      else sheet.widths.set(col, width);
      sheet.dirty = sheet.resized = true;
    };
    const next = Math.round(Math.min(1000, Math.max(32, pixels)));
    put(next);
    this.#record({ undo: () => put(before), redo: () => put(next) });
  }

  /** Rows or columns come or go, and every formula follows. */
  shift(sheet: Sheet, axis: 'row' | 'col', at: number, count: number): void {
    this.step(() => this.#shift(sheet, axis, at, count), this.#open);
  }
  #shift(sheet: Sheet, axis: 'row' | 'col', at: number, count: number): void {
    for (const { formula } of this.tables) {
      const [, on = '', range = ''] = /^(.*)!([A-Z0-9:]+)$/i.exec(formula) ?? [];
      const area = parseArea(range);
      if (!area || on.replace(/^'|'$/g, '').replace(/''/g, "'") !== sheet.name) continue;
      // A table of the file names its columns, so they cannot come or go.
      const breaks =
        axis === 'col'
          ? count > 0
            ? at > area.left && at <= area.right
            : at <= area.right && at - count > area.left
          : count < 0 && at <= area.top && at - count > area.top;
      if (breaks) throw new Error('This would break a table in the file.');
    }
    const move = { sheet: sheet.name, axis, at, count };
    const place = axis === 'row' ? rowOf : colOf;
    const moved = <T>(
      map: Map<number, T>,
      spot: (key: number) => number,
      put: (key: number, to: number) => number,
    ) => {
      const next = new Map<number, T>();
      for (const [key, item] of map) {
        const from = spot(key);
        const span = shiftSpan(from, from, at, count);
        if (span) next.set(put(key, span[0]), item);
      }
      return next;
    };
    const before = { cells: sheet.cells, widths: sheet.widths, notes: sheet.rowNotes };
    const cells = moved(sheet.cells, place, (key, to) =>
      axis === 'row' ? keyOf(to, colOf(key)) : keyOf(rowOf(key), to),
    );
    for (const key of cells.keys())
      if (place(key) >= (axis === 'row' ? maxRows : maxColumns))
        throw new Error('There is no room to move the cells further.');
    const after = {
      cells,
      widths:
        axis === 'col'
          ? moved(
              sheet.widths,
              (c) => c,
              (_, to) => to,
            )
          : sheet.widths,
      notes:
        axis === 'row'
          ? moved(
              sheet.rowNotes,
              (r) => r,
              (_, to) => to,
            )
          : sheet.rowNotes,
    };
    const swap = (to: typeof after, passed: number, from: number) => {
      sheet.cells = to.cells;
      sheet.widths = to.widths;
      sheet.rowNotes = to.notes;
      sheet.dirty = true;
      if (axis === 'col') sheet.resized = true;
      this.journal.push({ sheet: sheet.id, axis, at: from, count: passed });
      this.#stale = true;
    };
    swap(after, count, at);
    this.#record({
      move,
      undo: () => swap(before, -count, at),
      redo: () => swap(after, count, at),
    });
    this.#follow(move);
  }

  /** Writes formulas again that pointed at something that moved. */
  #follow(move: Move): void {
    for (const sheet of this.sheets) {
      // After its own rename a sheet is still meant by the old name.
      const own = 'name' in move && move.name === sheet.name ? move.sheet : sheet.name;
      for (const [key, cell] of sheet.cells) {
        if (cell.formula === undefined) continue;
        const formula = moveFormula(cell.formula, own, move);
        if (formula === cell.formula) continue;
        const rest: Cell = { ...cell, formula };
        delete rest.raw;
        this.set(sheet, rowOf(key), colOf(key), rest);
      }
    }
    for (const entry of [...this.names, ...this.tables]) {
      const formula = moveFormula(entry.formula, '', move);
      if (formula === entry.formula) continue;
      const before = entry.formula;
      entry.formula = formula;
      this.#record({
        undo: () => void (entry.formula = before),
        redo: () => void (entry.formula = formula),
      });
    }
  }

  freeName(base = 'Sheet'): string {
    for (let number = this.sheets.length + 1; ; number++)
      if (!this.sheetNamed(base + number)) return base + number;
  }
  #checkName(name: string, except?: Sheet): string {
    const clean = name.trim().slice(0, 31);
    if (!clean || /[\\/?*[\]:]/.test(clean) || clean.startsWith("'") || clean.endsWith("'"))
      throw new Error('A sheet name cannot be empty or hold \\ / ? * [ ] :');
    const other = this.sheetNamed(clean);
    if (other && other !== except) throw new Error('A sheet already has this name.');
    return clean;
  }
  #sheets(next: Sheet[], move?: Move): void {
    const before = this.sheets;
    const put = (sheets: Sheet[]) => {
      this.sheets = sheets;
      this.#stale = true;
    };
    put(next);
    this.#record({ ...(move ? { move } : {}), undo: () => put(before), redo: () => put(next) });
  }
  addSheet(name = this.freeName()): Sheet {
    const sheet = this.newSheet(this.#checkName(name));
    this.#sheets([...this.sheets, sheet]);
    return sheet;
  }
  removeSheet(sheet: Sheet): void {
    if (this.sheets.length < 2) throw new Error('A spreadsheet keeps at least one sheet.');
    this.step(() => {
      const move = { sheet: sheet.name };
      this.#sheets(
        this.sheets.filter((item) => item !== sheet),
        move,
      );
      this.#follow(move);
    }, this.#open);
  }
  rename(sheet: Sheet, name: string): void {
    const next = this.#checkName(name, sheet);
    const before = sheet.name;
    if (next === before) return;
    this.step(() => {
      const move = { sheet: before, name: next };
      const put = (value: string) => {
        sheet.name = value;
        this.#stale = true;
      };
      put(next);
      this.#record({ move, undo: () => put(before), redo: () => put(next) });
      this.#follow(move);
    }, this.#open);
  }

  get canUndo(): boolean {
    return this.#done.length > 0;
  }
  get canRedo(): boolean {
    return this.#undone.length > 0;
  }
  #back(step: Step): void {
    if ('key' in step) this.#put(step.sheet, step.key, step.before);
    else step.undo();
  }
  undo(): void {
    const group = this.#done.pop();
    if (!group) return;
    for (let index = group.steps.length - 1; index >= 0; index--) this.#back(group.steps[index]!);
    this.#undone.push(group);
    this.revision++;
  }
  redo(): void {
    const group = this.#undone.pop();
    if (!group) return;
    for (const step of group.steps)
      if ('key' in step) this.#put(step.sheet, step.key, step.after);
      else step.redo();
    this.#done.push(group);
    this.revision++;
  }
  /** Takes one group back, also when others came after it. Later writing in a cell stays. */
  revert(group: Group): void {
    if (this.#done.at(-1) === group) return this.undo();
    if (!this.#done.includes(group)) return;
    this.step(() => {
      for (let index = group.steps.length - 1; index >= 0; index--) {
        const step = group.steps[index]!;
        if ('key' in step && step.sheet.cells.get(step.key) === step.after)
          this.set(step.sheet, rowOf(step.key), colOf(step.key), step.before);
      }
    });
  }
  /** What moved since the file was read, as far as it is still moved. */
  moves(): Move[] {
    return [
      ...this.#settled,
      ...this.#done.flatMap(({ steps }) =>
        steps.flatMap((step) => ('move' in step && step.move ? [step.move] : [])),
      ),
    ];
  }

  /** The words of the sheets, for previews and search. */
  text(most = 400_000): string {
    let text = '';
    for (const sheet of this.sheets) {
      text += `${text ? '\n\n' : ''}[${sheet.name}]`;
      const { rows } = this.used(sheet);
      const lines = new Map<number, number>();
      for (const [key, cell] of sheet.cells)
        if (filled(cell)) lines.set(rowOf(key), Math.max(lines.get(rowOf(key)) ?? 0, colOf(key)));
      for (let row = 0; row < rows && text.length < most; row++) {
        const last = lines.get(row) ?? -1;
        const cells: string[] = [];
        for (let col = 0; col <= last; col++)
          cells.push(
            displayed(this.value(sheet, row, col), this.cell(sheet, row, col)?.format).replace(
              /[\t\n]/g,
              ' ',
            ),
          );
        text += '\n' + cells.join('\t');
      }
    }
    return text.slice(0, most);
  }
  /** Filled cells of a sheet row by row, as an agent reads them. */
  *addressed(sheet: Sheet): Iterable<[string, string][]> {
    const keys = [...sheet.cells].flatMap(([key, cell]) => (filled(cell) ? [key] : []));
    keys.sort((a, b) => a - b);
    for (let index = 0; index < keys.length; ) {
      const row = rowOf(keys[index]!);
      const line: [string, string][] = [];
      for (; index < keys.length && rowOf(keys[index]!) === row; index++) {
        const col = colOf(keys[index]!);
        const cell = sheet.cells.get(keys[index]!)!;
        const input = inputText(cell);
        line.push([
          columnName(col) + (row + 1),
          cell.formula === undefined
            ? input
            : `${input} (${displayed(this.value(sheet, row, col), cell.format)})`,
        ]);
      }
      yield line;
    }
  }
}

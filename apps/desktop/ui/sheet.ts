// Loaded only when a spreadsheet is opened or made. See desk.ts.
import {
  addressedText,
  extractSheetEdits,
  maxRows,
  moveFormula,
  parseArea,
  type Area,
  type SheetRows,
  offsetFormula,
  shiftSpan,
  stretchFormula,
  type SheetEdit,
} from '@maxelle/core';
import {
  colOf,
  displayed,
  filled,
  keyOf,
  readInput,
  rowOf,
  type Book,
  type Cell,
  type Group,
  type Sheet,
} from './sheet-book.js';
import { loadCalculator } from './sheet-engine.js';
import { SheetGrid } from './sheet-grid.js';
import { openCsv, openWorkbook, type Workbook } from './sheet-xlsx.js';

export { blankWorkbook } from './sheet-xlsx.js';

/** What the cells of a file show, for an agent that reads it without opening it. */
export function readRows(data: Uint8Array, csv: string | undefined): SheetRows[] {
  const { book } = csv === undefined ? openWorkbook(data) : openCsv(csv);
  let left = 400_000;
  try {
    return book.sheets.map((sheet) => {
      const used = book.used(sheet);
      const full = new Set<number>();
      for (const [key, cell] of sheet.cells) if (filled(cell)) full.add(rowOf(key));
      const rows: string[][] = [];
      for (let row = 0; row < used.rows && left > 0; row++) {
        const cells = full.has(row)
          ? Array.from({ length: used.cols }, (_, col) =>
              displayed(book.value(sheet, row, col), book.cell(sheet, row, col)?.format),
            )
          : [];
        left -= cells.join('').length;
        rows.push(cells);
      }
      return { name: sheet.name, rows };
    });
  } finally {
    book.close();
  }
}

export interface SheetEvents {
  changed(): void;
  moved(): void;
  failed(error: unknown): void;
}

const wasm = () => fetch(new URL('./ironcalc.wasm', document.baseURI));

/** A spreadsheet that is open, drawn or not. */
export class SheetWriter {
  readonly kind = 'sheet';
  readonly place = document.createElement('div');
  readonly #source: { data: Uint8Array; csv: string | undefined };
  readonly #events: SheetEvents;
  #workbook: Workbook | undefined;
  #grid: SheetGrid | undefined;
  #calculator: Promise<void> | undefined;
  /** Counts what the person wrote, to tell it apart from what an agent writes. */
  #written = 0;
  #agent: Group | undefined;

  constructor(data: Uint8Array, csv: string | undefined, events: SheetEvents) {
    this.#source = { data, csv };
    this.#events = events;
  }
  get book(): Book {
    return this.#workbook!.book;
  }

  async ready(): Promise<void> {
    const { data, csv } = this.#source;
    this.#workbook = csv === undefined ? openWorkbook(data) : openCsv(csv);
    if (this.book.hasFormulas) await this.calculate();
    this.#grid = new SheetGrid(this.place, {
      book: this.book,
      change: (work) => this.change(work),
      undo: () => this.use('history.undo'),
      redo: () => this.use('history.redo'),
      moved: this.#events.moved,
      failed: this.#events.failed,
    });
  }
  /** The engine is loaded with the first formula. */
  calculate(): Promise<void> {
    this.#calculator ??= loadCalculator(wasm).then(
      (calculator) => {
        this.book.use(calculator);
        this.book.settle();
        this.#grid?.draw();
      },
      (error: unknown) => {
        this.#calculator = undefined;
        throw error;
      },
    );
    return this.#calculator;
  }
  /** Something the person does. */
  change(work: (rev: number) => void): void {
    const before = this.book.revision;
    const rev = ++this.#written;
    try {
      this.book.step(() => work(rev));
    } catch (error) {
      this.#events.failed(error);
    }
    if (this.book.revision !== before) this.#after();
  }
  #after(): void {
    this.#grid?.draw();
    this.#events.changed();
    if (!this.book.calculates && this.book.hasFormulas)
      this.calculate().then(this.#events.moved, this.#events.failed);
  }
  use(tool: 'history.undo' | 'history.redo'): void {
    const before = this.book.revision;
    if (tool === 'history.undo') this.book.undo();
    else this.book.redo();
    if (this.book.revision !== before) this.#after();
  }
  /** Takes back what the agent did last, as one step. */
  takeBack(): void {
    if (!this.#agent) return;
    const before = this.book.revision;
    this.book.revert(this.#agent);
    this.#agent = undefined;
    if (this.book.revision !== before) this.#after();
  }
  mark(cells: ReadonlySet<Cell>): void {
    this.#grid?.mark(cells);
  }
  async save(): Promise<Uint8Array> {
    if (this.book.hasFormulas) await this.calculate();
    return this.#workbook!.save();
  }
  text(): string {
    return this.book.text();
  }
  focus(): void {
    this.#grid?.focus();
  }
  /** Selects cells such as Costs!A2:C9 and brings them into view. */
  reveal(range: string): void {
    const split = range.lastIndexOf('!');
    const sheet = this.book.sheetNamed(range.slice(0, split));
    const area: Area | undefined = parseArea(range.slice(split + 1));
    if (sheet && area) this.#grid?.reveal(sheet, area);
  }
  /** Draws again once the pane shows it. */
  shown(): void {
    this.#grid?.draw();
  }
  close(): void {
    this.#grid?.close();
    this.#workbook?.book.close();
  }

  /** What an agent does in one reply: one step to undo. */
  session() {
    const book = this.book;
    const start = ++this.#written;
    const journal = book.journal.length;
    const open = this.#grid?.sheet ?? book.sheets[0]!;
    /** Sheets by the names the agent knows. */
    const known = new Map(book.sheets.map((sheet) => [sheet.name.toLowerCase(), sheet.id]));
    const made = new Set<Cell>();
    const group: Group = { steps: [] };

    /** Where a row or column the agent was shown is now. */
    const now = (sheet: Sheet, axis: 'row' | 'col', place: number): number | undefined =>
      book.journal
        .slice(journal)
        .reduce<
          number | undefined
        >((at, passed) => (at === undefined || passed.sheet !== sheet.id || passed.axis !== axis ? at : shiftSpan(at, at, passed.at, passed.count)?.[0]), place);
    /** Addresses in a formula of the agent, moved the same way. */
    const moved = (sheet: Sheet, formula: string) =>
      book.journal.slice(journal).reduce((value, passed) => {
        const target = book.sheets.find(({ id }) => id === passed.sheet);
        return target ? moveFormula(value, sheet.name, { ...passed, sheet: target.name }) : value;
      }, formula);
    const theirs = (sheet: Sheet, row: number, col: number) =>
      (book.cell(sheet, row, col)?.rev ?? 0) > start;
    const meant = (sheet: Sheet, text: string) => {
      const content = readInput(text, { formulas: true });
      if (content.formula !== undefined) content.formula = moved(sheet, content.formula);
      return content;
    };
    const put = (sheet: Sheet, row: number, col: number, content: ReturnType<typeof meant>) => {
      book.write(sheet, row, col, content);
      let cell = book.cell(sheet, row, col);
      // An emptied cell is marked too.
      if (!cell) book.set(sheet, row, col, (cell = {}));
      made.add(cell);
    };

    const apply = (edit: SheetEdit): boolean => {
      const name = edit.sheet?.toLowerCase();
      const id = name === undefined ? open.id : known.get(name);
      let sheet = book.sheets.find((entry) => entry.id === id);
      if (!sheet) {
        if (name === undefined || id !== undefined || edit.kind !== 'set') return false;
        sheet = book.addSheet(edit.sheet);
        known.set(name, sheet.id);
      }
      let whole = true;
      if (edit.kind === 'insert') {
        const above = edit.after ? now(sheet, 'row', edit.after - 1) : -1;
        if (above === undefined) return false;
        // A formula in a new row names the new rows as they will be, so this insert leaves it alone.
        const rows = edit.rows.map((row) => row.map((text) => text && meant(sheet, text)));
        book.shift(sheet, 'row', above + 1, rows.length);
        rows.forEach((row, y) =>
          row.forEach((content, x) => {
            if (!content) return;
            // Under a heading the look comes from the row below it.
            const over = book.cell(sheet, above, x);
            const like = over?.bold ? book.cell(sheet, above + 1 + rows.length, x) : over;
            if (like && !like.bold)
              book.set(sheet, above + 1 + y, x, {
                ...(like.format ? { format: like.format } : {}),
                ...(like.xf === undefined ? {} : { xf: like.xf }),
                ...(like.italic ? { italic: true } : {}),
              });
            put(sheet, above + 1 + y, x, content);
          }),
        );
        for (const [key, cell] of [...sheet.cells]) {
          if (cell.formula === undefined || rowOf(key) <= above + rows.length) continue;
          const { name } = sheet;
          const col = colOf(key);
          const formula = stretchFormula(cell.formula, name, name, col, above, rows.length);
          if (formula === cell.formula) continue;
          put(sheet, rowOf(key), col, { formula });
        }
        return true;
      }
      if (edit.kind === 'delete') {
        const rows: number[] = [];
        for (let row = edit.from - 1; row < edit.to; row++) {
          const at = now(sheet, 'row', row);
          if (at !== undefined) rows.push(at);
        }
        const gone = new Set(rows);
        for (const [key, cell] of sheet.cells)
          if ((cell.rev ?? 0) > start && gone.has(Math.floor(key / keyOf(1, 0)))) return false;
        for (const row of rows.sort((a, b) => b - a)) book.shift(sheet, 'row', row, -1);
        return rows.length > 0;
      }
      const { top, left, bottom, right } = edit.area;
      const single = edit.kind === 'set' && edit.rows.length === 1 && edit.rows[0]!.length === 1;
      const one = top === bottom && left === right;
      // A block that starts at one cell reaches as far as it has values.
      const last =
        edit.kind === 'set' && one ? Math.min(maxRows - 1, top + edit.rows.length - 1) : bottom;
      for (let row = top; row <= last; row++) {
        const y = row - top;
        const line = edit.kind === 'set' ? edit.rows[single ? 0 : y] : undefined;
        if (edit.kind === 'set' && !line) continue;
        const end = edit.kind === 'set' && one ? left + line!.length - 1 : right;
        for (let col = left; col <= end; col++) {
          const x = col - left;
          let text = line?.[single ? 0 : x];
          if (edit.kind === 'set' && text === undefined) continue;
          const at = now(sheet, 'row', row);
          const across = now(sheet, 'col', col);
          if (at === undefined || across === undefined || theirs(sheet, at, across)) {
            whole = false;
            continue;
          }
          if (edit.kind === 'format') {
            book.look(sheet, at, across, edit.look);
            const cell = book.cell(sheet, at, across);
            if (cell) made.add(cell);
          } else if (edit.kind === 'clear') {
            if (filled(book.cell(sheet, at, across))) put(sheet, at, across, {});
          } else {
            if (single && !one && text!.startsWith('=')) text = offsetFormula(text!, y, x);
            put(sheet, at, across, meant(sheet, text!));
          }
        }
      }
      return whole;
    };

    const seen = new Set<string>();
    const shown = () => [open, ...book.sheets.filter((sheet) => sheet !== open)];
    return {
      read: (marker: string): string =>
        addressedText(
          shown().map((sheet) => ({ name: sheet.name, rows: book.addressed(sheet) })),
          marker,
        ),
      /** Applies the finished blocks that are new. Counts what was done and what did not fit. */
      follow: (reply: string): { done: number; skipped: number } => {
        const count = { done: 0, skipped: 0 };
        const before = book.revision;
        for (const edit of extractSheetEdits(reply).edits) {
          const key = JSON.stringify(edit);
          if (seen.has(key)) continue;
          seen.add(key);
          let fit = false;
          try {
            book.step(() => (fit = apply(edit)), group);
          } catch {
            fit = false;
          }
          if (fit) count.done++;
          else count.skipped++;
        }
        if (book.revision !== before) {
          this.#agent = group;
          this.#after();
          this.#grid?.mark(made, true);
        }
        return count;
      },
    };
  }
}

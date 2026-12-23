// Loaded only when a spreadsheet has a formula. See sheet.ts.
import init, { Model, type InitInput } from '@ironcalc/wasm';
import {
  colOf,
  rowOf,
  type Book,
  type Calculator,
  type Cell,
  type Fault,
  type Sheet,
  type Value,
} from './sheet-book.js';

/** Enough places to get a number back as it is. */
const exact = '0.00000000000000E+00';

let ready: Promise<unknown> | undefined;
export async function loadCalculator(
  wasm: () => InitInput | Promise<InitInput>,
): Promise<Calculator> {
  ready ??= Promise.resolve(wasm()).then((module) => init({ module_or_path: module }));
  await ready.catch((error: unknown) => {
    ready = undefined;
    throw error;
  });
  return new IronCalc();
}

class IronCalc implements Calculator {
  #model: Model | undefined;

  load(book: Book): void {
    this.close();
    const model = new Model('book', 'en', 'UTC', 'en');
    model.pauseEvaluation();
    book.sheets.forEach((_, index) => {
      if (index) model.newSheet();
      // Names are set once they all exist, so that none meets a default one.
      model.renameSheet(index, `maxelle-${index}`);
    });
    book.sheets.forEach((sheet, index) => model.renameSheet(index, sheet.name));
    for (const { name, formula, sheet } of book.names)
      try {
        model.newDefinedName(name, sheet, formula);
      } catch {
        /* A name it cannot take only leaves its formulas without a value. */
      }
    book.sheets.forEach((sheet, index) => {
      for (const [key, cell] of sheet.cells) this.#put(model, index, key, cell);
    });
    model.resumeEvaluation();
    model.evaluate();
    this.#model = model;
  }
  update(book: Book, changed: Iterable<readonly [Sheet, number]>): void {
    const model = this.#model;
    if (!model) return this.load(book);
    model.pauseEvaluation();
    for (const [sheet, key] of changed) {
      const index = book.sheets.indexOf(sheet);
      if (index >= 0) this.#put(model, index, key, sheet.cells.get(key));
    }
    model.resumeEvaluation();
    model.evaluate();
  }
  #put(model: Model, sheet: number, key: number, cell: Cell | undefined): void {
    const row = rowOf(key) + 1;
    const col = colOf(key) + 1;
    const value = cell?.value;
    if (cell?.formula !== undefined) {
      model.setUserInput(sheet, row, col, '=' + cell.formula);
      model.updateRangeStyle({ sheet, row, column: col, width: 1, height: 1 }, 'num_fmt', exact);
    } else if (value === undefined || typeof value === 'object')
      model.rangeClearContents(sheet, row, col, row, col);
    else
      model.setUserInput(
        sheet,
        row,
        col,
        // The apostrophe keeps text from being read as a number or a formula.
        typeof value === 'string' ? "'" + value : String(value).toUpperCase(),
      );
  }
  value(sheet: number, row: number, col: number): Value | Fault | undefined {
    const model = this.#model;
    if (!model) return undefined;
    const shown = model.getFormattedCellValue(sheet, row + 1, col + 1);
    const type = model.getCellType(sheet, row + 1, col + 1);
    if (type === 16) return { error: shown };
    if (type === 4) return shown.toUpperCase() === 'TRUE';
    if (type === 1) {
      const number = Number(shown);
      return Number.isNaN(number) ? shown : number;
    }
    return shown;
  }
  close(): void {
    this.#model?.free();
    this.#model = undefined;
  }
}

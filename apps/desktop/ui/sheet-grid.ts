// The grid of an open spreadsheet. Only the cells on the screen are drawn.
import {
  areaName,
  columnName,
  maxColumns,
  maxRows,
  offsetFormula,
  parseArea,
  type Area,
  type NumberFormat,
  type CellSpot,
} from '@maxelle/core';
import { icon, select } from '@maxelle/design-system';
import {
  colOf,
  displayed,
  filled,
  inputText,
  isFault,
  keyOf,
  readInput,
  rowOf,
  type Book,
  type Cell,
  type Sheet,
} from './sheet-book.js';
import { escapeText as e } from './view-helpers.js';

const decimalComma = (1.5).toLocaleString().includes(',');

const rowHeight = 26;
const headWidth = 52;
const columnWidth = 96;
const spare = 4;
const mostCopied = 200_000;

interface GridContext {
  book: Book;
  change(work: (rev: number) => void): void;
  undo(): void;
  redo(): void;
  moved(): void;
  failed(error: unknown): void;
}

const formats: readonly (readonly [NumberFormat, string])[] = [
  ['plain', 'Plain'],
  ['amount', 'Amount'],
  ['percent', 'Percent'],
  ['date', 'Date'],
];
const tool = (action: string, label: string, content: string) =>
  `<button type="button" class="web-tool" data-sheet="${action}" aria-label="${label}" title="${label}">${content}</button>`;
/** Small pictures of a grid with a row or column that comes or goes. */
const lines = (path: string) =>
  `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;

const view = `<div class="sheet-tools" role="toolbar" aria-label="Formatting">${tool('undo', 'Undo', icon('undo'))}${tool('redo', 'Redo', icon('redo'))}<i></i>${tool('bold', 'Bold', '<b>B</b>')}${tool('italic', 'Italic', '<em>I</em>')}${select({ options: formats.map(([value, label]) => ({ value, label })), value: 'plain', attrs: { 'aria-label': 'Number format' } })}<i></i>${tool('row-add', 'Insert rows above', lines('M4 5h16M4 10h16M12 14v7M8.5 17.5h7'))}${tool('row-delete', 'Delete rows', lines('M4 5h16M4 10h16M8.5 17.5h7'))}${tool('col-add', 'Insert columns to the left', lines('M14 4v16M19 4v16M6.5 8.5v7M3 12h7'))}${tool('col-delete', 'Delete columns', lines('M14 4v16M19 4v16M3 12h7'))}<button type="button" class="doc-print" data-document="print" aria-pressed="false" title="Show the spreadsheet in its own colours, as it prints">Print view</button></div>
<div class="sheet-bar"><input class="sheet-address" aria-label="Cell address" autocomplete="off" spellcheck="false"><span aria-hidden="true">fx</span><input class="sheet-formula" aria-label="Content of the cell" autocomplete="off" spellcheck="false"></div>
<div class="sheet-window"><div class="sheet-grid" role="grid" tabindex="0" aria-multiselectable="true" aria-describedby="sheet-keys"><div class="sheet-head" role="row" aria-rowindex="1"></div><div class="sheet-rows" role="rowgroup"></div></div><input class="sheet-editor" aria-label="Edit the cell" autocomplete="off" spellcheck="false" hidden></div>
<p id="sheet-keys" class="sr-only">Arrows move, Shift selects, Enter or F2 edits, Escape leaves the grid. Alt, Shift and the left or right arrow change the width of a column.</p>
<div class="sheet-foot"><div class="sheet-tabs" role="tablist" aria-label="Sheets"></div>${tool('sheet-add', 'Add a sheet', icon('plus'))}${tool('sheet-delete', 'Delete this sheet', icon('close'))}</div>`;

interface Copied {
  text: string;
  top: number;
  left: number;
  rows: (Cell | undefined)[][];
}
let copied: Copied | undefined;

export class SheetGrid {
  readonly #context: GridContext;
  readonly #root: HTMLElement;
  readonly #grid: HTMLElement;
  readonly #head: HTMLElement;
  readonly #rows: HTMLElement;
  readonly #editor: HTMLInputElement;
  readonly #formula: HTMLInputElement;
  readonly #address: HTMLInputElement;
  readonly #size = new ResizeObserver(() => this.draw());
  #sheet: number;
  /** The cell with the focus, and the far corner of the selection. */
  #at: CellSpot = { row: 0, col: 0 };
  #to: CellSpot = { row: 0, col: 0 };
  #marked: ReadonlySet<Cell> = new Set();
  /** Set while a cell is edited. Typing over a cell lets the arrows leave it. */
  #editing: { typed: boolean; field: HTMLInputElement; spot: CellSpot; sheet: number } | undefined;
  #lefts: number[] = [0];
  #used: { revision: number; sheet: number; rows: number; cols: number } | undefined;
  #frame = 0;
  #last: { id: string; at: number } | undefined;

  constructor(root: HTMLElement, context: GridContext) {
    this.#context = context;
    this.#root = root;
    this.#sheet = context.book.sheets[0]!.id;
    root.className = 'sheet dark';
    root.innerHTML = view;
    const find = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
    this.#grid = find('.sheet-grid');
    this.#head = find('.sheet-head');
    this.#rows = find('.sheet-rows');
    this.#editor = find('.sheet-editor');
    this.#formula = find('.sheet-formula');
    this.#address = find('.sheet-address');
    this.#listen();
    this.#size.observe(this.#grid);
    this.draw();
  }

  get sheet(): Sheet {
    const { sheets } = this.#context.book;
    const found = sheets.find(({ id }) => id === this.#sheet);
    if (found) return found;
    this.#sheet = sheets[0]!.id;
    return sheets[0]!;
  }
  focus(): void {
    this.#grid.focus({ preventScroll: true });
  }
  close(): void {
    this.#size.disconnect();
    cancelAnimationFrame(this.#frame);
  }

  get #area(): Area {
    return {
      top: Math.min(this.#at.row, this.#to.row),
      left: Math.min(this.#at.col, this.#to.col),
      bottom: Math.max(this.#at.row, this.#to.row),
      right: Math.max(this.#at.col, this.#to.col),
    };
  }
  #extent(): { rows: number; cols: number } {
    const sheet = this.sheet;
    const { revision } = this.#context.book;
    if (this.#used?.revision !== revision || this.#used.sheet !== sheet.id)
      this.#used = { revision, sheet: sheet.id, ...this.#context.book.used(sheet) };
    return {
      rows: Math.min(
        maxRows,
        Math.max(this.#used.rows + 40, 100, this.#at.row + 10, this.#to.row + 10),
      ),
      cols: Math.min(
        maxColumns,
        Math.max(this.#used.cols + 4, 26, this.#at.col + 3, this.#to.col + 3),
      ),
    };
  }
  #width(col: number): number {
    return this.sheet.widths.get(col) ?? columnWidth;
  }

  draw(): void {
    const sheet = this.sheet;
    const { rows, cols } = this.#extent();
    this.#lefts = [0];
    for (let col = 0; col < cols; col++) this.#lefts.push(this.#lefts[col]! + this.#width(col));
    const total = headWidth + this.#lefts[cols]!;
    const { scrollTop, scrollLeft, clientHeight, clientWidth } = this.#grid;
    const first = Math.max(0, Math.floor(scrollTop / rowHeight) - spare);
    const last = Math.min(
      rows - 1,
      Math.ceil((scrollTop + (clientHeight || 600)) / rowHeight) + spare,
    );
    let left = 0;
    while (left < cols - 1 && this.#lefts[left + 1]! < scrollLeft) left++;
    let right = left;
    while (right < cols - 1 && this.#lefts[right]! < scrollLeft + (clientWidth || 800)) right++;
    left = Math.max(0, left - 1);

    const at = this.#at;
    const area = this.#area;
    // The cell with the focus stays in the page even when it is scrolled away.
    const shownRows = range(first, last, at.row);
    const shownCols = range(left, right, at.col);
    const place = (col: number) =>
      `left:${headWidth + this.#lefts[col]!}px;width:${this.#width(col)}px`;

    this.#grid.setAttribute('aria-label', sheet.name);
    this.#grid.setAttribute('aria-rowcount', String(rows + 1));
    this.#grid.setAttribute('aria-colcount', String(cols + 1));
    this.#head.style.width = total + 'px';
    this.#head.innerHTML =
      `<div class="sheet-corner" role="columnheader" aria-colindex="1"><span class="sr-only">Row</span></div>` +
      shownCols
        .map(
          (col) =>
            `<div role="columnheader" aria-colindex="${col + 2}" data-col="${col}" style="${place(col)}"${col >= area.left && col <= area.right ? ' data-on' : ''}>${columnName(col)}<i data-resize="${col}" aria-hidden="true"></i></div>`,
        )
        .join('');
    this.#rows.style.width = total + 'px';
    this.#rows.style.height = rows * rowHeight + 'px';
    this.#rows.innerHTML = shownRows
      .map((row) => {
        const cells = shownCols.map((col) => {
          const cell = sheet.cells.get(keyOf(row, col));
          const value = this.#context.book.value(sheet, row, col);
          const selected =
            row >= area.top && row <= area.bottom && col >= area.left && col <= area.right;
          const marks = [
            typeof value === 'number' ? 'is-number' : '',
            typeof value === 'boolean' ? 'is-truth' : '',
            isFault(value) ? 'is-fault' : '',
            cell?.bold ? 'is-bold' : '',
            cell?.italic ? 'is-italic' : '',
            cell && this.#marked.has(cell) ? 'agent-change' : '',
            row === at.row && col === at.col ? 'is-active' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return `<div role="gridcell" id="${this.#idOf(row, col)}" aria-colindex="${col + 2}" aria-selected="${selected}" data-row="${row}" data-col="${col}" class="${marks}" style="${place(col)}">${e(displayed(value, cell?.format))}</div>`;
        });
        return `<div role="row" aria-rowindex="${row + 2}" style="top:${row * rowHeight}px"><div role="rowheader" aria-colindex="1" data-head="${row}"${row >= area.top && row <= area.bottom ? ' data-on' : ''}>${row + 1}</div>${cells.join('')}</div>`;
      })
      .join('');
    this.#grid.setAttribute('aria-activedescendant', this.#idOf(at.row, at.col));
    this.#bar();
    this.#tabs();
    this.#placeEditor();
  }
  #idOf(row: number, col: number): string {
    return `sheet-cell-${row}-${col}`;
  }

  #bar(): void {
    const { book } = this.#context;
    const cell = book.cell(this.sheet, this.#at.row, this.#at.col);
    const focused = this.#root.ownerDocument.activeElement;
    if (focused !== this.#address) this.#address.value = areaName(this.#area);
    if (!this.#editing && focused !== this.#formula) this.#formula.value = inputText(cell);
    const press = (action: string, on: boolean) =>
      (this.#root.querySelector<HTMLElement>(`[data-sheet="${action}"]`)!.ariaPressed = String(on));
    press('bold', !!cell?.bold);
    press('italic', !!cell?.italic);
    this.#root.querySelector('select')!.value = cell?.format ?? 'plain';
    this.#root.querySelector<HTMLButtonElement>('[data-sheet="undo"]')!.disabled = !book.canUndo;
    this.#root.querySelector<HTMLButtonElement>('[data-sheet="redo"]')!.disabled = !book.canRedo;
    this.#root.querySelector<HTMLButtonElement>('[data-sheet="sheet-delete"]')!.disabled =
      book.sheets.length < 2;
  }
  #tabs(): void {
    const host = this.#root.querySelector<HTMLElement>('.sheet-tabs')!;
    const wanted = JSON.stringify([
      this.#sheet,
      this.#context.book.sheets.map(({ id, name }) => [id, name]),
    ]);
    if (host.dataset.drawn === wanted || host.querySelector('input')) return;
    const held = host.contains(this.#root.ownerDocument.activeElement);
    host.dataset.drawn = wanted;
    host.innerHTML = this.#context.book.sheets
      .map(
        ({ id, name }) =>
          `<button type="button" role="tab" data-tab="${id}" aria-selected="${id === this.#sheet}" tabindex="${id === this.#sheet ? 0 : -1}" title="Double click or F2 to rename">${e(name)}</button>`,
      )
      .join('');
    if (held) host.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
  }

  reveal(sheet: Sheet, { top, left, bottom, right }: Area): void {
    this.#sheet = sheet.id;
    this.#at = { row: top, col: left };
    this.#to = { row: bottom, col: right };
    this.draw();
    // The range starts at the top, so what follows it is seen.
    this.#grid.scrollTop = top * rowHeight;
    this.#reveal(this.#at);
    this.draw();
    this.focus();
  }

  mark(cells: ReadonlySet<Cell>, show = false): void {
    this.#marked = cells;
    if (show && cells.size && !this.#editing) {
      const sheets = [this.sheet, ...this.#context.book.sheets];
      for (const sheet of sheets) {
        let found: number | undefined;
        for (const [key, cell] of sheet.cells)
          if (cells.has(cell) && (found === undefined || key < found)) found = key;
        if (found === undefined) continue;
        this.#sheet = sheet.id;
        this.#reveal({ row: rowOf(found), col: colOf(found) });
        break;
      }
    }
    this.draw();
  }

  #reveal({ row, col }: CellSpot): void {
    const grid = this.#grid;
    const top = row * rowHeight;
    const height = grid.clientHeight - rowHeight * 2;
    if (top < grid.scrollTop) grid.scrollTop = top;
    else if (height > 0 && top > grid.scrollTop + height) grid.scrollTop = top - height;
    let left = 0;
    for (let index = 0; index < col; index++) left += this.#width(index);
    const width = grid.clientWidth - headWidth - this.#width(col);
    if (left < grid.scrollLeft) grid.scrollLeft = left;
    else if (width > 0 && left > grid.scrollLeft + width) grid.scrollLeft = left - width;
  }
  #select(to: CellSpot, extend = false): void {
    const spot = {
      row: Math.min(maxRows - 1, Math.max(0, to.row)),
      col: Math.min(maxColumns - 1, Math.max(0, to.col)),
    };
    this.#to = spot;
    if (!extend) this.#at = spot;
    this.draw();
    this.#reveal(spot);
    this.draw();
  }
  /** The far end of the filled cells in this direction, as Ctrl with an arrow goes. */
  #edge(from: CellSpot, rows: number, cols: number): CellSpot {
    const sheet = this.sheet;
    const used = this.#context.book.used(sheet);
    const full = (row: number, col: number) => filled(sheet.cells.get(keyOf(row, col)));
    // From an empty stretch beyond the filled cells it still goes back to them, or to the start.
    const within = (row: number, col: number) =>
      row >= 0 &&
      col >= 0 &&
      row < Math.max(used.rows, from.row + 1) &&
      col < Math.max(used.cols, from.col + 1);
    let { row, col } = from;
    const running =
      full(row, col) && within(row + rows, col + cols) && full(row + rows, col + cols);
    while (within(row + rows, col + cols)) {
      if (running && !full(row + rows, col + cols)) break;
      row += rows;
      col += cols;
      if (!running && full(row, col)) break;
    }
    return { row, col };
  }

  #start(text: string | undefined, field = this.#editor): void {
    const spot = { ...this.#at };
    const sheet = this.sheet;
    this.#editing = { typed: text !== undefined, field, spot, sheet: sheet.id };
    if (field !== this.#editor) return;
    this.#reveal(spot);
    this.draw();
    field.hidden = false;
    field.value = text ?? inputText(sheet.cells.get(keyOf(spot.row, spot.col)));
    this.#placeEditor();
    field.focus({ preventScroll: true });
  }
  #placeEditor(): void {
    if (!this.#editing || this.#editing.field !== this.#editor) return;
    const { row, col } = this.#editing.spot;
    const style = this.#editor.style;
    style.left = headWidth + (this.#lefts[col] ?? 0) - this.#grid.scrollLeft + 'px';
    style.top = rowHeight * (row + 1) - this.#grid.scrollTop + 'px';
    style.minWidth = this.#width(col) + 'px';
  }
  #stop(keep: boolean): void {
    const editing = this.#editing;
    if (!editing) return;
    this.#editing = undefined;
    const text = editing.field.value;
    this.#editor.hidden = true;
    const sheet = this.#context.book.sheets.find(({ id }) => id === editing.sheet);
    const { row, col } = editing.spot;
    if (keep && sheet && text !== inputText(sheet.cells.get(keyOf(row, col))))
      this.#context.change((rev) =>
        this.#context.book.write(
          sheet,
          row,
          col,
          readInput(text, { formulas: true, decimalComma }),
          rev,
        ),
      );
    else this.draw();
  }

  /** Every selected cell, as far as the sheet holds anything or the selection is small. */
  #each(work: (row: number, col: number) => void): void {
    const { top, left, bottom, right } = this.#area;
    if ((bottom - top + 1) * (right - left + 1) > mostCopied)
      throw new Error('Select fewer cells at once.');
    for (let row = top; row <= bottom; row++)
      for (let col = left; col <= right; col++) work(row, col);
  }
  #clear(): void {
    const { book } = this.#context;
    const sheet = this.sheet;
    this.#context.change((rev) =>
      this.#each((row, col) => {
        if (filled(book.cell(sheet, row, col))) book.write(sheet, row, col, {}, rev);
      }),
    );
  }
  #toggle(key: 'bold' | 'italic'): void {
    const { book } = this.#context;
    const sheet = this.sheet;
    this.#context.change((rev) => {
      let all = true;
      this.#each((row, col) => (all &&= !!book.cell(sheet, row, col)?.[key]));
      this.#each((row, col) => book.look(sheet, row, col, { [key]: !all }, rev));
    });
  }
  #lines(axis: 'row' | 'col', remove: boolean): void {
    const { top, left, bottom, right } = this.#area;
    const at = axis === 'row' ? top : left;
    const count = (axis === 'row' ? bottom - top : right - left) + 1;
    const sheet = this.sheet;
    this.#context.change(() => this.#context.book.shift(sheet, axis, at, remove ? -count : count));
  }

  #copy(data: DataTransfer): void {
    const { book } = this.#context;
    const sheet = this.sheet;
    const { top, left, bottom, right } = this.#area;
    const used = book.used(sheet);
    // A whole column is selected to the end of the grid, which is mostly empty.
    const last = Math.max(top, Math.min(bottom, used.rows - 1));
    const end = Math.max(left, Math.min(right, used.cols - 1));
    if ((last - top + 1) * (end - left + 1) > mostCopied)
      throw new Error('Select fewer cells to copy.');
    const rows: (Cell | undefined)[][] = [];
    const text: string[] = [];
    for (let row = top; row <= last; row++) {
      const cells: (Cell | undefined)[] = [];
      const words: string[] = [];
      for (let col = left; col <= end; col++) {
        const cell = book.cell(sheet, row, col);
        cells.push(cell);
        const word =
          cell?.formula === undefined
            ? inputText(cell).replace(/^'/, '')
            : displayed(book.value(sheet, row, col), cell.format);
        words.push(/[\t\n"]/.test(word) ? `"${word.replace(/"/g, '""')}"` : word);
      }
      rows.push(cells);
      text.push(words.join('\t'));
    }
    copied = { text: text.join('\n'), top, left, rows };
    data.setData('text/plain', copied.text);
  }
  #paste(text: string): void {
    this.#last = undefined;
    const clean = text.replace(/\r\n?/g, '\n').replace(/\n$/, '');
    if (!clean) return;
    const own = copied?.text === clean ? copied : undefined;
    // Text from elsewhere is only ever values, never a formula.
    const rows: (Cell | string | undefined)[][] = own?.rows ?? tabbed(clean);
    const { book } = this.#context;
    const sheet = this.sheet;
    const area = this.#area;
    const height = rows.length;
    const width = Math.max(...rows.map((row) => row.length));
    // A selection that holds the block a whole number of times is filled with it.
    const times = (size: number, block: number) => (size % block ? block : size);
    const down = times(area.bottom - area.top + 1, height);
    const across = times(area.right - area.left + 1, width);
    if (down * across > mostCopied) return this.#context.failed(new Error('Paste less at once.'));
    this.#context.change((rev) => {
      for (let y = 0; y < down; y++)
        for (let x = 0; x < across; x++) {
          const item = rows[y % height]![x % width];
          const row = area.top + y;
          const col = area.left + x;
          if (typeof item === 'string')
            book.write(sheet, row, col, readInput(item, { decimalComma }), rev);
          else if (!item) book.write(sheet, row, col, {}, rev);
          else {
            const cell: Cell = { ...item };
            delete cell.raw;
            delete cell.array;
            if (cell.formula !== undefined)
              cell.formula = offsetFormula(
                cell.formula,
                row - (own!.top + (y % height)),
                col - (own!.left + (x % width)),
              );
            book.set(sheet, row, col, { ...cell, rev });
          }
        }
    });
    this.#at = { row: area.top, col: area.left };
    this.#to = { row: area.top + down - 1, col: area.left + across - 1 };
    this.draw();
  }

  #key(event: KeyboardEvent): void {
    this.#last = undefined;
    const command = event.metaKey || event.ctrlKey;
    const key = event.key.toLowerCase();
    const at = event.shiftKey ? this.#to : this.#at;
    const step: Record<string, readonly [number, number]> = {
      arrowup: [-1, 0],
      arrowdown: [1, 0],
      arrowleft: [0, -1],
      arrowright: [0, 1],
    };
    const page = Math.max(1, Math.floor(this.#grid.clientHeight / rowHeight) - 2);
    const direction = step[key];
    const done = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (direction && event.altKey && event.shiftKey && direction[1]) {
      done();
      const sheet = this.sheet;
      const { left, right } = this.#area;
      return this.#context.change(() => {
        for (let col = left; col <= right; col++)
          this.#context.book.width(sheet, col, this.#width(col) + direction[1] * 8);
      });
    }
    if (direction) {
      done();
      return this.#select(
        command
          ? this.#edge(at, ...direction)
          : { row: at.row + direction[0], col: at.col + direction[1] },
        event.shiftKey,
      );
    }
    if (command) {
      const act: Record<string, () => void> = {
        z: () => (event.shiftKey ? this.#context.redo() : this.#context.undo()),
        y: () => this.#context.redo(),
        b: () => this.#toggle('bold'),
        i: () => this.#toggle('italic'),
        a: () => {
          const { rows, cols } = this.#context.book.used(this.sheet);
          this.#at = { row: 0, col: 0 };
          this.#to = { row: Math.max(0, rows - 1), col: Math.max(0, cols - 1) };
          this.draw();
        },
        home: () => this.#select({ row: 0, col: 0 }),
        end: () => {
          const { rows, cols } = this.#context.book.used(this.sheet);
          this.#select({ row: rows - 1, col: cols - 1 });
        },
      };
      if (!act[key]) return;
      done();
      return act[key]();
    }
    const moves: Record<string, () => void> = {
      tab: () => this.#select({ row: this.#at.row, col: this.#at.col + (event.shiftKey ? -1 : 1) }),
      home: () => this.#select({ row: at.row, col: 0 }, event.shiftKey),
      end: () =>
        this.#select(
          { row: at.row, col: this.#context.book.used(this.sheet).cols - 1 },
          event.shiftKey,
        ),
      pageup: () => this.#select({ row: at.row - page, col: at.col }, event.shiftKey),
      pagedown: () => this.#select({ row: at.row + page, col: at.col }, event.shiftKey),
      enter: () => this.#start(undefined),
      f2: () => this.#start(undefined),
      delete: () => this.#clear(),
      backspace: () => this.#clear(),
      escape: () => this.#root.querySelector<HTMLElement>('[role="tab"][tabindex="0"]')?.focus(),
    };
    if (moves[key]) {
      done();
      return moves[key]();
    }
    // The key goes on into the field, so accented letters arrive as typed.
    if (event.key.length === 1 && !event.isComposing) {
      event.stopPropagation();
      this.#start('');
    }
  }

  #fieldKey(event: KeyboardEvent): void {
    event.stopPropagation();
    if (event.isComposing) return;
    const leave = (rows: number, cols: number) => {
      event.preventDefault();
      const { spot } = this.#editing!;
      this.#stop(true);
      this.focus();
      this.#select({ row: spot.row + rows, col: spot.col + cols });
    };
    if (!this.#editing) return;
    const arrows: Record<string, readonly [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      ArrowLeft: [0, -1],
      ArrowRight: [0, 1],
    };
    if (event.key === 'Enter') leave(event.shiftKey ? -1 : 1, 0);
    else if (event.key === 'Tab') leave(0, event.shiftKey ? -1 : 1);
    else if (event.key === 'Escape') {
      event.preventDefault();
      this.#stop(false);
      this.focus();
    } else if (this.#editing.typed && this.#editing.field === this.#editor) {
      const way = arrows[event.key];
      if (way && !this.#editor.value.startsWith('=')) leave(...way);
    }
  }

  #tab(id: number): void {
    this.#stop(true);
    this.#sheet = id;
    this.#at = this.#to = { row: 0, col: 0 };
    this.#grid.scrollTop = this.#grid.scrollLeft = 0;
    this.draw();
    this.#context.moved();
  }
  #rename(button: HTMLElement): void {
    const sheet = this.#context.book.sheet(Number(button.dataset.tab));
    const field = this.#root.ownerDocument.createElement('input');
    field.value = sheet.name;
    field.maxLength = 31;
    field.setAttribute('aria-label', 'Name of the sheet');
    button.replaceWith(field);
    field.select();
    field.focus();
    let open = true;
    const finish = (keep: boolean, refocus: boolean) => {
      if (!open) return;
      open = false;
      const name = field.value;
      const host = field.parentElement!;
      field.remove();
      delete host.dataset.drawn;
      if (keep && name.trim() && name !== sheet.name)
        this.#context.change(() => this.#context.book.rename(sheet, name));
      this.draw();
      if (refocus) host.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    };
    field.addEventListener('blur', () => finish(true, false));
    field.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        finish(event.key === 'Enter', true);
      }
    });
  }

  #act(action: string): void {
    this.#last = undefined;
    const { book } = this.#context;
    this.#stop(true);
    if (action === 'undo') this.#context.undo();
    else if (action === 'redo') this.#context.redo();
    else if (action === 'bold' || action === 'italic') this.#toggle(action);
    else if (action === 'row-add' || action === 'row-delete')
      this.#lines('row', action === 'row-delete');
    else if (action === 'col-add' || action === 'col-delete')
      this.#lines('col', action === 'col-delete');
    else if (action === 'sheet-add')
      this.#context.change(() => {
        this.#sheet = book.addSheet().id;
        this.#at = this.#to = { row: 0, col: 0 };
      });
    else if (action === 'sheet-delete') {
      const sheet = this.sheet;
      this.#context.change(() => book.removeSheet(sheet));
    }
  }

  #pointer(event: PointerEvent): void {
    const target = event.target as HTMLElement;
    if (event.button) return;
    const resize = target.dataset.resize;
    if (resize !== undefined) return this.#resize(event, Number(resize));
    const cell = target.closest<HTMLElement>('[role="gridcell"]');
    const row = target.closest<HTMLElement>('[data-head]')?.dataset.head;
    const col = target.closest<HTMLElement>('[role="columnheader"][data-col]')?.dataset.col;
    if (!cell && row === undefined && col === undefined) return;
    event.preventDefault();
    this.#stop(true);
    this.focus();
    const { rows, cols } = this.#extent();
    if (row !== undefined) {
      if (!event.shiftKey) this.#at = { row: Number(row), col: 0 };
      this.#to = { row: Number(row), col: cols - 1 };
      return this.draw();
    }
    if (col !== undefined) {
      if (!event.shiftKey) this.#at = { row: 0, col: Number(col) };
      this.#to = { row: rows - 1, col: Number(col) };
      return this.draw();
    }
    const spot = (item: HTMLElement) => ({
      row: Number(item.dataset.row),
      col: Number(item.dataset.col),
    });
    this.#to = spot(cell!);
    if (!event.shiftKey) this.#at = this.#to;
    this.draw();
    // Cells are drawn anew on a click, so the browser's own double click does not arrive.
    const twice = this.#last?.id === cell!.id && event.timeStamp - this.#last.at < 500;
    this.#last = twice ? undefined : { id: cell!.id, at: event.timeStamp };
    if (twice) return this.#start(undefined);
    const move = (next: PointerEvent) => {
      const over = this.#root.ownerDocument
        .elementFromPoint(next.clientX, next.clientY)
        ?.closest<HTMLElement>('[role="gridcell"]');
      if (!over || !this.#grid.contains(over)) return;
      const to = spot(over);
      if (to.row === this.#to.row && to.col === this.#to.col) return;
      // A drag is not the first half of a double click.
      this.#last = undefined;
      this.#to = to;
      this.draw();
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  }
  #resize(event: PointerEvent, col: number): void {
    this.#last = undefined;
    event.preventDefault();
    const sheet = this.sheet;
    const before = sheet.widths.get(col);
    const from = this.#width(col);
    let width = from;
    const move = (next: PointerEvent) => {
      width = Math.min(1000, Math.max(32, from + next.clientX - event.clientX));
      sheet.widths.set(col, width);
      this.draw();
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      if (before === undefined) sheet.widths.delete(col);
      else sheet.widths.set(col, before);
      if (width !== from) this.#context.change(() => this.#context.book.width(sheet, col, width));
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  }

  #listen(): void {
    const root = this.#root;
    const grid = this.#grid;
    grid.addEventListener('scroll', () => {
      this.#frame ||= requestAnimationFrame(() => {
        this.#frame = 0;
        this.draw();
      });
    });
    grid.addEventListener('pointerdown', (event) => this.#pointer(event));
    grid.addEventListener('keydown', (event) => this.#key(event));
    for (const type of ['copy', 'cut', 'paste'] as const)
      grid.addEventListener(type, (event) => {
        if (!event.clipboardData) return;
        event.preventDefault();
        try {
          if (type === 'paste') this.#paste(event.clipboardData.getData('text/plain'));
          else {
            this.#copy(event.clipboardData);
            if (type === 'cut') this.#clear();
          }
        } catch (error) {
          this.#context.failed(error);
        }
      });
    this.#editor.addEventListener('keydown', (event) => this.#fieldKey(event));
    this.#editor.addEventListener('blur', () => this.#stop(true));
    this.#formula.addEventListener('focus', () => this.#start(undefined, this.#formula));
    this.#formula.addEventListener('keydown', (event) => this.#fieldKey(event));
    this.#formula.addEventListener('blur', () => this.#stop(true));
    this.#address.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Escape') this.focus();
      if (event.key !== 'Enter') return;
      const area = parseArea(this.#address.value);
      this.focus();
      if (!area) return this.draw();
      this.#at = { row: area.top, col: area.left };
      this.#to = { row: area.bottom, col: area.right };
      this.draw();
      this.#reveal(this.#at);
    });
    root.querySelector('.sheet-tools')!.addEventListener('mousedown', (event) => {
      if (!(event.target instanceof HTMLSelectElement)) event.preventDefault();
    });
    root.querySelector('select')!.addEventListener('change', (event) => {
      const format = (event.target as HTMLSelectElement).value as NumberFormat;
      const sheet = this.sheet;
      this.#context.change((rev) =>
        this.#each((row, col) => this.#context.book.look(sheet, row, col, { format }, rev)),
      );
      this.focus();
    });
    root.addEventListener('click', (event) => {
      const button = (event.target as Element).closest('button');
      if (button?.dataset.sheet) this.#act(button.dataset.sheet);
      else if (button?.dataset.tab) this.#tab(Number(button.dataset.tab));
    });
    const tabs = root.querySelector<HTMLElement>('.sheet-tabs')!;
    tabs.addEventListener('dblclick', (event) => {
      const button = (event.target as Element).closest<HTMLElement>('[role="tab"]');
      if (button) this.#rename(button);
    });
    tabs.addEventListener('keydown', (event) => {
      const button = event.target as HTMLElement;
      if (!button.dataset.tab) return;
      const { sheets } = this.#context.book;
      const index = sheets.findIndex(({ id }) => id === Number(button.dataset.tab));
      const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: sheets.length - 1 }[
        event.key
      ];
      if (event.key === 'F2') this.#rename(button);
      else if (next !== undefined && sheets.length) {
        this.#tab(sheets[(next + sheets.length) % sheets.length]!.id);
        tabs.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
      } else return;
      event.preventDefault();
      event.stopPropagation();
    });
  }
}

const range = (first: number, last: number, also: number): number[] => {
  const list = Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => first + index);
  if (also < first) list.unshift(also);
  else if (also > last) list.push(also);
  return list;
};

/** Rows of tab-separated text, with quoted cells as spreadsheets copy them. */
function tabbed(text: string): string[][] {
  const rows: string[][] = [[]];
  const cell = /("(?:[^"]|"")*"(?=[\t\n]|$)|[^\t\n]*)([\t\n]|$)/gy;
  for (const [, value = '', end] of text.matchAll(cell)) {
    rows.at(-1)!.push(/^".*"$/s.test(value) ? value.slice(1, -1).replace(/""/g, '"') : value);
    if (end === '\n') rows.push([]);
    else if (!end) break;
  }
  return rows;
}

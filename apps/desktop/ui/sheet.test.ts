import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync, zlibSync } from 'fflate';
import { Book, displayed, inputText, keyOf, readInput } from './sheet-book.js';
import { loadCalculator } from './sheet-engine.js';
import { SheetWriter } from './sheet.js';
import { blankWorkbook, openCsv, openWorkbook, type Workbook } from './sheet-xlsx.js';

const wasm = () => readFileSync(new URL(import.meta.resolve('@ironcalc/wasm/wasm_bg.wasm')));
async function calculating(workbook: Workbook): Promise<Workbook> {
  workbook.book.use(await loadCalculator(wasm));
  return workbook;
}
const sheetOf = (book: Book) => book.sheets[0]!;
const put = (book: Book, row: number, col: number, text: string) =>
  book.write(sheetOf(book), row, col, readInput(text, { formulas: true }));
const shown = (book: Book, row: number, col: number) =>
  displayed(book.value(sheetOf(book), row, col), book.cell(sheetOf(book), row, col)?.format);
const part = (data: Uint8Array, name: string) => strFromU8(unzipSync(data)[name]!);

/** A workbook the way Excel writes one, with things the editor does not know. */
function excelFile(): Uint8Array {
  const files = unzipSync(blankWorkbook());
  const set = (name: string, xml: string) => (files[name] = strToU8(xml));
  const edit = (name: string, from: string, to: string) =>
    set(
      name,
      strFromU8(files[name]!).replace(from, () => to),
    );
  set(
    'xl/sharedStrings.xml',
    '<sst><si><t>Rent</t></si><si><r><rPr><b/></rPr><t>Me</t></r><r><t>dia</t></r></si></sst>',
  );
  edit(
    'xl/_rels/workbook.xml.rels',
    '</Relationships>',
    '<Relationship Id="rId9" Type="x/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId8" Type="x/calcChain" Target="calcChain.xml"/></Relationships>',
  );
  set('xl/calcChain.xml', '<calcChain/>');
  set('xl/theme/theme1.xml', '<a:theme>untouched </a:theme>');
  set('xl/charts/chart1.xml', '<c:chartSpace><c:f>Sheet1!$B$1:$B$2</c:f></c:chartSpace>');
  edit(
    'xl/styles.xml',
    '</cellXfs>',
    '<xf numFmtId="0" fontId="0" fillId="1" borderId="0" xfId="0"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>',
  );
  edit('xl/styles.xml', '<cellXfs count="1">', '<cellXfs count="3">');
  edit(
    'xl/workbook.xml',
    '</sheets>',
    '</sheets><definedNames><definedName name="total">Sheet1!$B$3</definedName></definedNames>',
  );
  edit(
    'xl/worksheets/sheet1.xml',
    '<sheetData/>',
    '<cols><col min="1" max="1" width="20" customWidth="1" style="1"/></cols><sheetData>' +
      '<row r="1" ht="30" customHeight="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>2400</v></c><c r="C1" s="2"><v>46000</v></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" s="1"><v>600</v></c></row>' +
      '<row r="3"><c r="B3"><f>SUM(B1:B2)</f><v>3000</v></c><c r="C3"><f t="shared" ref="C3:D3" si="0">B3*2</f><v>6000</v></c><c r="D3"><f t="shared" si="0"/><v>12000</v></c></row>' +
      '</sheetData><mergeCells count="1"><mergeCell ref="A5:B6"/></mergeCells>',
  );
  return zipSync(files);
}

test('reads shared strings, formulas, shared formulas, dates and widths', async () => {
  const { book } = await calculating(openWorkbook(excelFile()));
  const sheet = sheetOf(book);
  assert.equal(shown(book, 0, 0), 'Rent');
  assert.equal(shown(book, 1, 0), 'Media');
  assert.equal(shown(book, 0, 2), '2025-12-09');
  assert.equal(shown(book, 2, 1), '3000');
  assert.equal(book.cell(sheet, 2, 3)!.formula, 'C3*2');
  assert.equal(sheet.widths.get(0), 145);
});

test('a save without changes gives the file back', async () => {
  const data = excelFile();
  const workbook = await calculating(openWorkbook(data));
  assert.equal(workbook.save(), data);
});

test('a save changes only what was written and keeps the rest', async () => {
  const data = excelFile();
  const workbook = await calculating(openWorkbook(data));
  const { book } = workbook;
  put(book, 0, 1, '2600');
  const saved = workbook.save();
  const sheet = part(saved, 'xl/worksheets/sheet1.xml');
  for (const name of [
    'xl/theme/theme1.xml',
    'xl/charts/chart1.xml',
    'xl/sharedStrings.xml',
    'xl/styles.xml',
  ])
    assert.deepEqual(unzipSync(saved)[name], unzipSync(data)[name], name);
  assert.ok(sheet.includes('<c r="A1" t="s"><v>0</v></c>'));
  assert.ok(sheet.includes('<c r="B2" s="1"><v>600</v></c>'));
  assert.ok(sheet.includes('<row r="1" ht="30" customHeight="1">'));
  assert.ok(sheet.includes('<mergeCell ref="A5:B6"/>'));
  assert.ok(sheet.includes('style="1"'));
  assert.ok(sheet.includes('<c r="B3"><f>SUM(B1:B2)</f><v>3200</v></c>'));
  assert.ok(!unzipSync(saved)['xl/calcChain.xml']);
  assert.ok(part(saved, 'xl/workbook.xml').includes('fullCalcOnLoad="1"'));
  const again = await calculating(openWorkbook(saved));
  assert.equal(shown(again.book, 2, 3), '12800');
});

test('rows that come and go move formulas, merged cells, names and charts', async () => {
  const workbook = await calculating(openWorkbook(excelFile()));
  const { book } = workbook;
  book.shift(sheetOf(book), 'row', 1, 1);
  put(book, 1, 1, '100');
  assert.equal(shown(book, 3, 1), '3100');
  let saved = workbook.save();
  assert.ok(part(saved, 'xl/worksheets/sheet1.xml').includes('<mergeCell ref="A6:B7"/>'));
  assert.ok(part(saved, 'xl/workbook.xml').includes('Sheet1!$B$4'));
  assert.ok(part(saved, 'xl/charts/chart1.xml').includes('Sheet1!$B$1:$B$3'));
  book.undo();
  book.undo();
  saved = workbook.save();
  assert.ok(part(saved, 'xl/worksheets/sheet1.xml').includes('<mergeCell ref="A5:B6"/>'));
  assert.ok(part(saved, 'xl/workbook.xml').includes('Sheet1!$B$3'));
});

test('formats become styles beside the ones of the file', async () => {
  const workbook = await calculating(openWorkbook(excelFile()));
  const { book } = workbook;
  book.look(sheetOf(book), 1, 1, { bold: true, format: 'amount' });
  const saved = workbook.save();
  assert.match(
    part(saved, 'xl/styles.xml'),
    /<cellXfs count="4">.*numFmtId="4" fontId="1" fillId="1"/,
  );
  const again = openWorkbook(saved).book;
  assert.deepEqual(
    [again.cell(sheetOf(again), 1, 1)!.bold, again.cell(sheetOf(again), 1, 1)!.format],
    [true, 'amount'],
  );
});

test('sheets can be added, renamed and deleted', async () => {
  const workbook = await calculating(openWorkbook(blankWorkbook()));
  const { book } = workbook;
  const second = book.addSheet('Data');
  book.write(second, 0, 0, { value: 5 });
  put(book, 0, 0, '=Data!A1*2');
  assert.equal(shown(book, 0, 0), '10');
  book.rename(second, 'Q 1');
  assert.equal(book.cell(sheetOf(book), 0, 0)!.formula, "'Q 1'!A1*2");
  assert.equal(shown(book, 0, 0), '10');
  const two = openWorkbook(workbook.save()).book;
  assert.deepEqual(
    two.sheets.map(({ name }) => name),
    ['Sheet1', 'Q 1'],
  );
  book.removeSheet(second);
  assert.equal(shown(book, 0, 0), '#REF!');
  book.undo();
  assert.equal(shown(book, 0, 0), '10');
  book.removeSheet(sheetOf(book));
  const one = openWorkbook(workbook.save()).book;
  assert.deepEqual(
    one.sheets.map(({ name }) => name),
    ['Q 1'],
  );
});

test('text from a CSV file never becomes a formula', async () => {
  const workbook = await calculating(openCsv('name;amount\n=1+1;007\n"a;b";2,5\n'));
  const { book } = workbook;
  assert.equal(book.cell(sheetOf(book), 1, 0)!.formula, undefined);
  assert.equal(shown(book, 1, 0), '=1+1');
  assert.equal(shown(book, 1, 1), '007');
  assert.equal(book.value(sheetOf(book), 2, 1), 2.5);
  const saved = workbook.save();
  assert.ok(!part(saved, 'xl/worksheets/sheet1.xml').includes('<f>'));
  assert.equal(inputText(openWorkbook(saved).book.sheets[0]!.cells.get(keyOf(1, 0))), "'=1+1");
});

test('a file that unpacks too large is refused before it is unpacked', () => {
  const huge = zipSync({ 'xl/workbook.xml': new Uint8Array(101_000_000) }, { level: 1 });
  assert.ok(huge.length < 2_000_000);
  assert.throws(() => openWorkbook(huge), /too large/);
  assert.throws(() => openWorkbook(zlibSync(new Uint8Array(10))), /could not be read/);
});

test('typed text keeps what it means', () => {
  for (const text of ['12.5', '12%', '2026-03-01', 'TRUE', 'abc', '007', "'12", "'=x", '=A1+1'])
    assert.equal(inputText(readInput(text, { formulas: true })), text, text);
});

test('a row an agent adds above a total is counted and looks like its neighbours', async () => {
  Object.assign(globalThis, { document: { createElement: () => ({}) } });
  const { book } = await calculating(openWorkbook(excelFile()));
  book.look(sheetOf(book), 1, 1, { format: 'amount' });
  const writer = new SheetWriter(excelFile(), undefined, {
    changed() {},
    moved() {},
    failed: assert.fail,
  });
  Object.defineProperty(writer, 'book', { get: () => book });
  writer
    .session()
    .follow('~~~~maxelle-cells insert rows after 2\nDeposit | 4800\nKey | 50\n~~~~\n');
  assert.equal(book.cell(sheetOf(book), 4, 1)!.formula, 'SUM(B1:B4)');
  assert.equal(shown(book, 4, 1), '7850');
  assert.equal(shown(book, 2, 1), '4,800.00');
  writer.takeBack();
  assert.equal(shown(book, 2, 1), '3000');
});

test('a number typed with a decimal comma is a number where people write it so', () => {
  assert.equal(readInput('2400,50', { decimalComma: true }).value, 2400.5);
  assert.equal(readInput('2400,50').value, '2400,50');
});

test('one group of changes is taken back even after later writing', () => {
  const book = new Book();
  book.sheets.push(book.newSheet('S'));
  const agent = book.step(() => {
    put(book, 0, 0, '1');
    put(book, 1, 0, '2');
  });
  put(book, 1, 0, 'mine');
  book.revert(agent);
  assert.equal(shown(book, 0, 0), '');
  assert.equal(shown(book, 1, 0), 'mine');
  book.undo();
  assert.equal(shown(book, 0, 0), '1');
});

test('the blocks of one reply apply once, keep addresses as shown and undo together', async () => {
  // Without a window there is nothing to draw, so only the book is opened.
  Object.assign(globalThis, { document: { createElement: () => ({}) } });
  const writer = new SheetWriter(excelFile(), undefined, {
    changed() {},
    moved() {},
    failed: assert.fail,
  });
  Object.defineProperty(writer, 'calculate', { value: async () => {} });
  const book = openWorkbook(excelFile()).book;
  Object.defineProperty(writer, 'book', { get: () => book });
  const session = writer.session();
  assert.match(session.read('m'), /A1: Rent \| B1: 2400/);
  writer.change((rev) => book.write(sheetOf(book), 1, 1, { value: 1 }, rev));
  const reply =
    '~~~~maxelle-cells insert rows after 1\nWater | 10 | =B2*2\n~~~~\n~~~~maxelle-cells set B1:B2\n1\n2\n~~~~\n~~~~maxelle-cells set D1:D2\n=B1*2\n~~~~\n~~~~maxelle-cells set A9';
  assert.deepEqual(session.follow(reply), { done: 2, skipped: 1 });
  assert.deepEqual(session.follow(reply), { done: 0, skipped: 0 });
  const at = (row: number, col: number) => inputText(book.cell(sheetOf(book), row, col));
  assert.equal(at(1, 2), '=B2*2');
  // What the person wrote meanwhile stays.
  assert.equal(at(2, 1), '1');
  assert.equal(at(0, 1), '1');
  assert.deepEqual([at(0, 3), at(2, 3)], ['=B1*2', '=B3*2']);
  writer.takeBack();
  assert.equal(at(0, 1), '2400');
  assert.equal(at(1, 1), '1');
});

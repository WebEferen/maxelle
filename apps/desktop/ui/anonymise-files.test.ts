import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { addSelection, findPersonalData, hiddenEntries, type Candidate } from '@maxelle/core';
import { hideInFile, readUnits, restoreInFile, type OfficeKind } from './anonymise-files.js';
import { keyOf } from './sheet-book.js';
import { loadCalculator } from './sheet-engine.js';
import { openWorkbook } from './sheet-xlsx.js';

// Made-up people and numbers only.
const name = 'Jan Testowy';
const traces = [
  'testowy',
  '44051401359',
  '440514 01359',
  'jan@example.com',
  'jan%40example',
  '600 100 200',
  '600100200',
  '14.05.1944',
  '1944-05-14',
];

const zip = (files: Record<string, string | Uint8Array>) =>
  zipSync(
    Object.fromEntries(
      Object.entries(files).map(([path, value]) => [
        path,
        typeof value === 'string' ? strToU8(value) : value,
      ]),
    ),
  );
const part = (data: Uint8Array, path: string) => strFromU8(unzipSync(data)[path]!);

/** No part, no file name, not even words split between runs may hold one of them. */
function assertNoTrace(data: Uint8Array): void {
  for (const [path, bytes] of Object.entries(unzipSync(data))) {
    const xml = strFromU8(bytes);
    for (const view of [path, xml, xml.replace(/<[^>]*>/g, '')])
      for (const trace of traces)
        assert.ok(!view.toLowerCase().includes(trace), `${trace} is left in ${path}`);
  }
}

async function choose(data: Uint8Array, kind: OfficeKind): Promise<Candidate[]> {
  const units = readUnits(data, kind);
  return addSelection(await findPersonalData(units), name, units)!.candidates;
}

const w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const r = 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const run = (text: string, bold = false) =>
  `<w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (...runs: string[]) => `<w:p>${runs.join('')}</w:p>`;
const relationships = (...items: string[]) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items.join('')}</Relationships>`;
const link = (id: string, type: string, target: string, external = false) =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"${external ? ' TargetMode="External"' : ''}/>`;

const jpeg = new Uint8Array([
  0xff,
  0xd8,
  0xff,
  0xe1,
  0,
  13,
  ...strToU8('Jan Testowy'),
  0xff,
  0xda,
  1,
  2,
  0xff,
  0xd9,
]);

const word = () =>
  zip({
    '[Content_Types].xml':
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/docProps/custom.xml" ContentType="application/xml"/></Types>',
    '_rels/.rels': relationships(link('rId1', 'officeDocument', 'word/document.xml')),
    'docProps/core.xml': `<cp:coreProperties xmlns:cp="c" xmlns:dc="d"><dc:creator>${name}</dc:creator><cp:lastModifiedBy>Somebody Else</cp:lastModifiedBy></cp:coreProperties>`,
    'docProps/custom.xml': `<Properties><property name="Owner"><v>${name}</v></property></Properties>`,
    'docProps/thumbnail.jpeg': jpeg,
    'customXml/item1.xml': '<data>44051401359</data>',
    'word/people.xml': `<w15:people xmlns:w15="x"><w15:person w15:author="${name}"/></w15:people>`,
    'word/media/image1.jpeg': jpeg,
    'word/_rels/document.xml.rels': relationships(
      link('rId2', 'hyperlink', 'mailto:jan%40example.com', true),
      link('rId3', 'header', 'header1.xml'),
      link('rId4', 'image', 'media/image1.jpeg'),
      link('rId5', 'attachedTemplate', 'file:///C:/Users/JanTestowy/t.dotx', true),
    ),
    'word/settings.xml': `<w:settings ${w} ${r}><w:attachedTemplate r:id="rId1"/><w:docVars><w:docVar w:name="pesel" w:val="44051401359"/></w:docVars></w:settings>`,
    'word/document.xml': `<?xml version="1.0"?><w:document ${w} ${r}><w:body>${[
      paragraph(
        run('Contract of Jan Test'),
        run('owy', true),
        run(', PESEL 4405140'),
        run('1359.'),
      ),
      paragraph(
        '<w:hyperlink r:id="rId2">',
        run('jan@exa'),
        run('mple.com '),
        '</w:hyperlink>',
        '<w:r><w:t>Phone +48 600</w:t><w:tab/><w:t>100 200</w:t></w:r>',
      ),
      `<w:tbl><w:tr><w:tc>${paragraph(run('Date of birth'))}</w:tc><w:tc>${paragraph(run('14.05.'), run('1944'))}</w:tc></w:tr></w:tbl>`,
      paragraph(
        run('Kept '),
        `<w:del w:author="${name}"><w:r><w:delText>PESEL 44051401359</w:delText></w:r></w:del>`,
        `<w:ins w:author="${name}">${run('added')}</w:ins>`,
      ),
      paragraph(
        '<w:fldSimple w:instr="HYPERLINK &quot;mailto:jan@example.com&quot;">',
        run('mail'),
        '</w:fldSimple>',
        `<w:r><w:drawing><wp:inline xmlns:wp="p"><wp:docPr id="1" name="${name}.jpeg" descr="Photo of ${name}"/></wp:inline></w:drawing></w:r>`,
      ),
      paragraph(
        '<w:r><w:instrText>HYPERLINK "tel:+48600</w:instrText></w:r>',
        '<w:r><w:instrText>100200"</w:instrText></w:r>',
      ),
    ].join('')}</w:body></w:document>`,
    'word/header1.xml': `<w:hdr ${w}>${paragraph(run('JAN TESTOWY'))}</w:hdr>`,
    'word/footer1.xml': `<w:ftr ${w}>${paragraph(run('jan@example.com'))}</w:ftr>`,
    'word/footnotes.xml': `<w:footnotes ${w}><w:footnote w:id="1">${paragraph(run('PESEL 440514 01359'))}</w:footnote></w:footnotes>`,
    'word/comments.xml': `<w:comments ${w}><w:comment w:id="1" w:author="${name}" w:initials="JT">${paragraph(run('Ask Jan '), run('Testowy.'))}</w:comment></w:comments>`,
  });

test('a Word file keeps its look and holds no trace of what was hidden', async () => {
  const original = word();
  const candidates = await choose(original, 'docx');
  assert.deepEqual(candidates.map(({ replacement }) => replacement).sort(), [
    'Birth date 1',
    'E-mail 1',
    'Hidden 1',
    'PESEL 1',
    'Phone 1',
  ]);
  const copy = hideInFile(original, 'docx', candidates);
  assertNoTrace(copy);
  const document = part(copy, 'word/document.xml');
  assert.match(document, /Contract of Hidden 1<\/w:t>/);
  assert.match(document, /<w:rPr><w:b\/><\/w:rPr>/);
  assert.match(document, /Birth date 1/);
  assert.match(document, /added/);
  assert.doesNotMatch(document, /w:del|w:ins /);
  assert.match(part(copy, 'word/header1.xml'), /Hidden 1/);
  assert.match(part(copy, 'word/footnotes.xml'), /PESEL 1/);
  assert.match(part(copy, 'word/comments.xml'), /w:author="Author"/);
  assert.match(part(copy, 'word/_rels/document.xml.rels'), /https:\/\/hidden\.invalid\//);
  const left = Object.keys(unzipSync(copy));
  for (const gone of ['customXml/item1.xml', 'word/people.xml', 'docProps/thumbnail.jpeg'])
    assert.ok(!left.includes(gone), gone);
  assert.ok(!strFromU8(unzipSync(copy)['docProps/core.xml']!).includes('Somebody'));

  const table = candidates.map(({ replacement, value }) => ({ replacement, value }));
  const real = restoreInFile(copy, 'docx', table);
  assert.match(part(real, 'word/document.xml'), /Contract of Jan Testowy/);
  assert.match(part(real, 'word/document.xml'), /44051401359/);
  assert.match(part(real, 'word/footnotes.xml'), /44051401359/);
});

test('a value the person keeps stays', async () => {
  const original = word();
  const candidates = (await choose(original, 'docx')).map((item) =>
    item.kind === 'pesel' ? { ...item, hidden: false } : item,
  );
  const copy = hideInFile(original, 'docx', candidates);
  assert.match(part(copy, 'word/footnotes.xml'), /440514 01359/);
  assert.doesNotMatch(part(copy, 'word/header1.xml'), /TESTOWY/);
});

const main = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const inline = (at: string, text: string) =>
  `<c r="${at}" t="inlineStr"><is><t>${text}</t></is></c>`;
const excel = () =>
  zip({
    '[Content_Types].xml':
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>',
    '_rels/.rels': relationships(link('rId1', 'officeDocument', 'xl/workbook.xml')),
    'docProps/app.xml': `<Properties><Company>${name}</Company><TitlesOfParts><v>${name}</v></TitlesOfParts></Properties>`,
    'docProps/core.xml': `<cp:coreProperties xmlns:cp="c" xmlns:dc="d"><dc:creator>${name}</dc:creator></cp:coreProperties>`,
    'xl/workbook.xml': `<workbook ${main} ${r}><fileSharing userName="${name}"/><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/><sheet name="Sum" sheetId="2" r:id="rId2"/></sheets><definedNames><definedName name="who">'${name}'!$A$2</definedName></definedNames></workbook>`,
    'xl/_rels/workbook.xml.rels': relationships(
      link('rId1', 'worksheet', 'worksheets/sheet1.xml'),
      link('rId2', 'worksheet', 'worksheets/sheet2.xml'),
      link('rId3', 'styles', 'styles.xml'),
      link('rId4', 'sharedStrings', 'sharedStrings.xml'),
    ),
    'xl/styles.xml': `<styleSheet ${main}><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>`,
    'xl/sharedStrings.xml': `<sst ${main}><si><t>Name</t></si><si><r><t>Jan </t></r><r><rPr><b/></rPr><t>Testowy</t></r></si><si><t>Old: 44051401359</t></si></sst>`,
    'xl/worksheets/sheet1.xml': `<worksheet ${main} ${r}><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c>${inline('B1', 'PESEL')}${inline('C1', 'Data urodzenia')}${inline('D1', 'Telefon')}${inline('E1', 'Amount')}</row><row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>44051401359</v></c><c r="C2" s="1"><v>16206</v></c><c r="D2"><v>600100200</v></c><c r="E2"><v>1250</v></c></row></sheetData><headerFooter><oddHeader>&amp;LFile of ${name}</oddHeader></headerFooter><hyperlinks><hyperlink ref="A2" r:id="rId9" display="jan@example.com"/></hyperlinks></worksheet>`,
    'xl/worksheets/_rels/sheet1.xml.rels': relationships(
      link('rId9', 'hyperlink', 'mailto:jan@example.com', true),
      link('rId8', 'comments', '../comments1.xml'),
    ),
    'xl/comments1.xml': `<comments ${main}><authors><author>${name}</author></authors><commentList><comment ref="A2" authorId="0"><text><r><t>Call 600 100 </t></r><r><t>200</t></r></text></comment></commentList></comments>`,
    'xl/worksheets/sheet2.xml': `<worksheet ${main}><sheetData><row r="1"><c r="A1" t="str"><f>'${name}'!A2</f><v>${name}</v></c><c r="B1"><f>'${name}'!E2*2</f><v>2500</v></c><c r="C1" t="str"><f>CONCATENATE('${name}'!A2," ok")</f><v>${name} ok</v></c></row></sheetData></worksheet>`,
  });

test('a spreadsheet holds no trace and its formulas still work', async () => {
  const original = excel();
  const candidates = await choose(original, 'xlsx');
  assert.deepEqual(candidates.map(({ replacement }) => replacement).sort(), [
    'Birth date 1',
    'E-mail 1',
    'Hidden 1',
    'PESEL 1',
    'Phone 1',
  ]);
  const copy = hideInFile(original, 'xlsx', candidates);
  assertNoTrace(copy);
  const { book } = openWorkbook(copy);
  assert.deepEqual(
    book.sheets.map((sheet) => sheet.name),
    ['Hidden 1', 'Sum'],
  );
  book.use(
    await loadCalculator(() =>
      readFileSync(new URL(import.meta.resolve('@ironcalc/wasm/wasm_bg.wasm'))),
    ),
  );
  book.settle();
  const [first, sum] = book.sheets;
  assert.equal(book.value(first!, 1, 0), 'Hidden 1');
  assert.equal(book.value(first!, 1, 1), 'PESEL 1');
  assert.equal(book.value(first!, 1, 2), 'Birth date 1');
  assert.equal(book.value(first!, 1, 3), 'Phone 1');
  assert.equal(book.value(first!, 1, 4), 1250);
  assert.equal(book.value(sum!, 0, 0), 'Hidden 1');
  assert.equal(book.value(sum!, 0, 1), 2500);
  assert.equal(book.value(sum!, 0, 2), 'Hidden 1 ok');
  assert.ok(sum!.cells.get(keyOf(0, 0))?.formula?.includes("'Hidden 1'!A2"));
  book.close();

  const table = candidates.map(({ replacement, value }) => ({ replacement, value }));
  const real = openWorkbook(restoreInFile(copy, 'xlsx', table)).book;
  assert.equal(real.sheets[0]!.name, name);
  assert.equal(real.value(real.sheets[0]!, 1, 1), '44051401359');
});

test('a CSV file is replaced as text', async () => {
  const data = strToU8('Name;PESEL;Amount\nJan Testowy;44051401359;600 100 200,50\n');
  const candidates = await choose(data, 'csv');
  const copy = strFromU8(hideInFile(data, 'csv', candidates));
  assert.equal(copy.replace('\ufeff', ''), 'Name;PESEL;Amount\nHidden 1;PESEL 1;600 100 200,50\n');
});

test('a file that cannot be read is refused', () => {
  assert.throws(() => readUnits(strToU8('not a zip'), 'docx'), /could not be read/);
  assert.throws(
    () => readUnits(zip({ 'word/document.xml': '<a><b></a>' }), 'docx'),
    /could not be read/,
  );
});

test('a CSV file gets every form of a name back where it stood', () => {
  const data = new TextEncoder().encode('Kto,Komu\n"Anna Nowak, biuro",dla Anny Nowak\n');
  const candidates = [
    { kind: 'person' as const, value: 'Anna Nowak', replacement: 'Person 1', hidden: true },
  ];
  const made = hideInFile(data, 'csv', candidates);
  const table = hiddenEntries(
    readUnits(data, 'csv').map(({ text }) => text),
    candidates,
  );
  const back = new TextDecoder().decode(restoreInFile(made, 'csv', table));
  assert.equal(back.replace(/^\ufeff/, ''), 'Kto,Komu\n"Anna Nowak, biuro",dla Anny Nowak\n');
});

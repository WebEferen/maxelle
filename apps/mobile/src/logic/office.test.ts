import assert from 'node:assert/strict';
import test from 'node:test';
import { strToU8, zipSync } from 'fflate';
import { documentKind, documentText, opensHere } from './office.js';

test('the phone reads the words of a Word file and a sheet', () => {
  const docx = zipSync({
    'word/document.xml': strToU8('<w:p><w:t>Hello</w:t></w:p><w:p><w:t>World</w:t></w:p>'),
  });
  assert.equal(documentText('a.docx', docx), 'Hello\nWorld');
  const xlsx = zipSync({
    'xl/workbook.xml': strToU8('<sheet name="Costs" />'),
    'xl/worksheets/sheet1.xml': strToU8('<row r="1"><c r="A1"><v>5</v></c></row>'),
  });
  assert.equal(documentText('b.xlsx', xlsx), '[Costs]\n5');
  assert.deepEqual(
    [opensHere('deck.maxslides'), documentKind('deck.maxslides')],
    [false, 'Presentation'],
  );
});

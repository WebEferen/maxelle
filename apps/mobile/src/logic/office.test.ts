import assert from 'node:assert/strict';
import test from 'node:test';
import { blankScene, stringifyScene, type Agent } from '@maxelle/core';
import { strToU8, zipSync } from 'fflate';
import type { RemoteDocument } from '../../../../packages/sync/documents.js';
import { aboutText, listed } from './document-list.js';
import { documentKind, documentWords, readDocument } from './office.js';

const bytes = (text: string) => new TextEncoder().encode(text);

test('a Word file keeps its headings, lists, emphasis and tables', () => {
  const docx = zipSync({
    'word/document.xml': strToU8(
      '<w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Trip &amp; costs</w:t></w:r></w:p>' +
        '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Fly </w:t></w:r><w:r><w:rPr><w:i w:val="false"/></w:rPr><w:t>Friday</w:t></w:r></w:p>' +
        '<w:p><w:pPr><w:numPr/></w:pPr><w:r><w:t>Passport</w:t></w:r></w:p><w:p/>' +
        '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Hotel</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>90</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>',
    ),
  });
  const reading = readDocument('a.docx', docx);
  assert.deepEqual(reading, {
    kind: 'word',
    blocks: [
      { kind: 'heading', level: 1, runs: [{ text: 'Trip & costs' }] },
      { kind: 'paragraph', runs: [{ text: 'Fly ', bold: true }, { text: 'Friday' }] },
      { kind: 'item', runs: [{ text: 'Passport' }] },
      { kind: 'table', rows: [['Hotel', '90']] },
    ],
  });
  assert.equal(documentWords(reading), 'Trip & costs\nFly Friday\nPassport\nHotel\t90');
});

test('sheets, scenes and web pages are read in their own form', () => {
  const xlsx = zipSync({
    'xl/workbook.xml': strToU8('<sheet name="Costs" />'),
    'xl/worksheets/sheet1.xml': strToU8('<row r="1"><c r="A1"><v>5</v></c></row>'),
  });
  assert.deepEqual(readDocument('b.xlsx', xlsx), {
    kind: 'sheets',
    sheets: [{ name: 'Costs', rows: [['5']] }],
  });
  assert.deepEqual(readDocument('c.csv', bytes('a,b\n1,2')), {
    kind: 'sheets',
    sheets: [
      {
        name: '',
        rows: [
          ['a', 'b'],
          ['1', '2'],
        ],
      },
    ],
  });
  const deck = readDocument('d.maxslides', bytes(stringifyScene(blankScene('slides'))));
  assert.equal(deck.kind, 'scene');
  const page = readDocument('e.html', bytes('<p>Hi</p><script>steal()</script><p>There</p>'));
  assert.equal(documentWords(page), 'Hi\nThere\n');
  assert.equal(documentKind('deck.maxslides'), 'Presentation');
});

test('the list is newest first, says who and when, and is searched by both', () => {
  const now = new Date('2026-12-24T15:00:00');
  const agents = [{ id: 'maxelle', name: 'Maxelle' }] as Agent[];
  const document = (id: string, title: string, at?: string, by?: string) =>
    ({ id, title, name: `${id}.md`, ...(at ? { at, by } : {}) }) as RemoteDocument;
  const all = [
    document('a', 'Notes'),
    document('b', 'Trip', '2026-12-24T10:05:00', 'maxelle'),
    document('c', 'Costs', '2026-12-23T09:00:00', ''),
  ];
  assert.deepEqual(
    listed(all, agents, '', now).map((entry) => aboutText(entry, agents, now)),
    ['Markdown · Today 10:05 · Maxelle', 'Markdown · Yesterday 09:00 · You', 'Markdown'],
  );
  assert.deepEqual(
    listed(all, agents, 'maxelle trip', now).map(({ id }) => id),
    ['b'],
  );
});

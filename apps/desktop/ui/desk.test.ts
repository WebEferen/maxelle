import assert from 'node:assert/strict';
import test from 'node:test';
import { fileNameOf } from './desk.js';

test('a title becomes a file name every system accepts', () => {
  assert.equal(fileNameOf('Offer: A/B?'), 'Offer- A-B-.docx');
  assert.equal(fileNameOf('../../secret'), 'secret.docx');
  assert.equal(fileNameOf('...'), 'Document.docx');
});

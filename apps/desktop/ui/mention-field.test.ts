import assert from 'node:assert/strict';
import test from 'node:test';
import { caretOutside, pieceEdit } from './mention-field.js';

const value = 'ask #Ann Lee now';
const spans = [{ start: 4, end: 12 }];
const at = (start: number, end = start) => ({ start, end });
const back = 'deleteContentBackward';

test('one Backspace takes a named chat away, with the space that came with it', () => {
  assert.deepEqual(pieceEdit(value, at(12), spans, back), { start: 4, end: 12, text: '' });
  assert.deepEqual(pieceEdit(value, at(13), spans, back), { start: 4, end: 13, text: '' });
  assert.equal(pieceEdit(value, at(14), spans, back), undefined);
  assert.equal(pieceEdit(value, at(4), spans, back), undefined);
  assert.deepEqual(pieceEdit(value, at(4), spans, 'deleteContentForward'), {
    start: 4,
    end: 12,
    text: '',
  });
});

test('a selection that touches a name takes the whole name', () => {
  assert.deepEqual(pieceEdit(value, at(8, 14), spans, back), { start: 4, end: 14, text: '' });
  assert.deepEqual(pieceEdit(value, at(0, 6), spans, 'insertText', 'x'), {
    start: 0,
    end: 12,
    text: 'x',
  });
  assert.equal(pieceEdit(value, at(0, 14), spans, back), undefined);
});

test('typing beside a name cannot turn it into another word', () => {
  assert.deepEqual(pieceEdit(value, at(12), spans, 'insertText', 's'), {
    start: 12,
    end: 12,
    text: ' s',
  });
  assert.equal(pieceEdit(value, at(12), spans, 'insertText', ','), undefined);
  assert.deepEqual(pieceEdit(value, at(4), spans, 'insertText', 'a'), {
    start: 4,
    end: 4,
    text: 'a ',
    caret: 5,
  });
  assert.equal(pieceEdit(value, at(2), spans, 'insertText', 'a'), undefined);
});

test('the caret steps over a name', () => {
  assert.equal(caretOutside(5, 4, spans), 12);
  assert.equal(caretOutside(11, 12, spans), 4);
  assert.equal(caretOutside(2, 9, spans), 2);
  assert.equal(caretOutside(6, 8, spans), 4);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dictation, heard, written } from './dictation.js';

test('adds the words after what was typed, and replaces the guess as it changes', () => {
  let now = dictation('Buy');
  assert.equal(written(now, 100), 'Buy');
  now = heard(now, 'bred', false);
  assert.equal(written(now, 100), 'Buy bred');
  now = heard(now, 'bread and', false);
  assert.equal(written(now, 100), 'Buy bread and');
  now = heard(now, 'bread and milk.', true);
  now = heard(now, 'Jutro rano', false);
  assert.equal(written(now, 100), 'Buy bread and milk. Jutro rano');
});

test('puts no second space where one is there already', () => {
  const now = heard(heard(dictation('Note:\n'), ' first.', true), ' Second.', true);
  assert.equal(written(now, 100), 'Note:\nfirst. Second.');
  assert.equal(written(heard(dictation(''), ' Hello', false), 100), 'Hello');
});

test('keeps to the limit of the field without cutting what was typed', () => {
  assert.equal(written(heard(dictation('abc'), 'defgh', true), 6), 'abc de');
  assert.equal(written(heard(dictation('abcdef'), 'gh', true), 4), 'abcdef');
});

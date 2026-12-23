import assert from 'node:assert/strict';
import test from 'node:test';
import { dollars, xCost, xHasLink, xLength, xMentions } from './x-text.js';

test('characters are counted the way X counts them', () => {
  assert.equal(xLength('Hello'), 5);
  assert.equal(xLength('café'), 4);
  assert.equal(xLength('cafe\u0301'), 4);
  assert.equal(xLength('zażółć'), 6);
  assert.equal(xLength('日本語'), 6);
  assert.equal(xLength('👍'), 2);
  assert.equal(xLength('👨‍👩‍👧‍👦'), 2);
  assert.equal(xLength('🇵🇱'), 2);
  assert.equal(xLength('1️⃣'), 2);
  assert.equal(xLength('© 2026'), 6);
  assert.equal(xLength('…'), 2);
});

test('every link counts 23 and costs more', () => {
  const long = 'https://maxelle.ai/' + 'a'.repeat(100);
  assert.equal(xLength(long), 23);
  assert.equal(xLength(`See ${long}.`), 4 + 23 + 1);
  assert.equal(xLength('maxelle.ai'), 23);
  assert.ok(xHasLink('Try maxelle.ai today'));
  assert.ok(!xHasLink('e.g. this, or ana@example.com'));
  assert.ok(!xHasLink('Version 1.2 is out.Now'));
  assert.equal(xCost(['plain', 'see maxelle.ai']), 0.215);
  assert.equal(dollars(0.015), '$0.015');
  assert.equal(dollars(0.2), '$0.20');
});

test('a mention is seen, an address of mail is not', () => {
  assert.ok(xMentions('thanks @maria'));
  assert.ok(!xMentions('ana@example.com'));
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { noticeHtml, stacked, type Notice } from './notices.js';

const done = (text: string, openId?: string): Notice => ({ kind: 'done', text, openId });
const reply = (text: string, openId: string): Notice => ({
  kind: 'reply',
  text,
  openId,
  from: { agentId: 'mira', name: 'Mira', title: 'Trip' },
});

test('three at most, newest first, and repeats move to the front', () => {
  let list: Notice[] = [];
  for (const text of ['a', 'b', 'c', 'd']) list = stacked(list, done(text));
  assert.deepEqual(
    list.map((n) => n.text),
    ['d', 'c', 'b'],
  );
  assert.deepEqual(
    stacked(list, done('b')).map((n) => n.text),
    ['b', 'd', 'c'],
  );
});

test('one conversation keeps one reply card, which also covers its finished task', () => {
  const list = stacked(stacked<Notice>([], reply('first', 'r')), reply('second', 'r'));
  assert.deepEqual(
    list.map((n) => n.text),
    ['second'],
  );
  assert.equal(stacked(list, done('The task is finished.', 'r')).length, 1);
  assert.equal(
    stacked(list, { kind: 'error', text: 'x could not finish.', openId: 'r' }).length,
    2,
  );
});

test('text from a reply cannot add markup', () => {
  const html = noticeHtml(reply('<img src=x>', 'r"><b>'));
  assert.doesNotMatch(html, /<img src=x>|<b>/);
});

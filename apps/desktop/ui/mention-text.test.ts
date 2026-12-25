import assert from 'node:assert/strict';
import test from 'node:test';
import { chatQuery, matchingAgents, mentionQuery } from '@maxelle/core';
import { highlightChats, highlightMentions } from './mention-text.js';

test('only known agents are highlighted, never inside addresses or tags', () => {
  const marked = highlightMentions(
    'Hej @mira i @Zośka, nie mira@mira.pl ani @Mirabel <code title="@Mira">',
    ['Mira', 'Zośka'],
  );
  assert.equal(
    marked,
    'Hej <span class="mention">@mira</span> i <span class="mention">@Zośka</span>, nie mira@mira.pl ani @Mirabel <code title="@Mira">',
  );
  assert.equal(highlightMentions('@A&lt;b', ['A<b']), '<span class="mention">@A&lt;b</span>');
});

test('the query is the @ word at the caret and filters by the start of the name', () => {
  assert.deepEqual(mentionQuery('ask @Mi', 7), { start: 4, query: 'Mi' });
  assert.deepEqual(mentionQuery('@', 1), { start: 0, query: '' });
  assert.equal(mentionQuery('mail@example', 12), null);
  assert.equal(mentionQuery('@Mira done now', 14), null);
  const agents = [{ name: 'Mira' }, { name: 'Maxelle' }];
  assert.deepEqual(matchingAgents(agents, 'ma'), [{ name: 'Maxelle' }]);
  assert.equal(matchingAgents(agents, '').length, 2);
});

test('the chat being typed after "#" can be several words', () => {
  assert.deepEqual(chatQuery('ask #Trip to', 12), { start: 4, query: 'Trip to' });
  assert.deepEqual(chatQuery('#', 1), { start: 0, query: '' });
  for (const value of ['# heading', 'issue#4', '##', '#one @Mi'])
    assert.equal(chatQuery(value, value.length), null);
});

test('chips replace only the named titles outside tags and escapes', () => {
  const chips = [
    { title: "Ann's", html: '<b>A</b>' },
    { title: '39', html: '<b>B</b>' },
  ];
  assert.equal(
    highlightChats('see #Ann&#39;s and <a href="#39">x</a> it&#39;s', chips),
    'see <b>A</b> and <a href="#39">x</a> it&#39;s',
  );
});

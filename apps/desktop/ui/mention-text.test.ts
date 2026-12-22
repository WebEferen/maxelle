import assert from 'node:assert/strict';
import test from 'node:test';
import { highlightMentions, matchingAgents, mentionQuery } from './mention-text.js';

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

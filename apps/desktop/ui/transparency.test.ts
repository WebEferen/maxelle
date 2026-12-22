import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addAudit,
  createRoom,
  createWorkspace,
  diffLines,
  workOf,
  type AuditEntry,
} from '@maxelle/core';
import { lastThought } from './growing-reply.js';
import { workStrip } from './views/control-card.js';
import { changeText, changeView } from './views/file-card.js';
import { logView } from './views/log.js';

test('changes show what is around them and count the rest', () => {
  const old = Array.from({ length: 20 }, (_, index) => `line ${index}`);
  const now = old.map((line, index) => (index === 10 ? '<b>' : line));
  const html = changeView(diffLines(old.join('\n'), now.join('\n')));
  assert.match(html, /7 unchanged lines[\s\S]*Removed: <\/span>line 10[\s\S]*&lt;b&gt;/);
  assert.match(html, /6 unchanged lines/);
  assert.doesNotMatch(html, /line 6</);
  assert.match(changeView(diffLines('a', 'a')), /says the same/);
  assert.equal(changeText({ from: '', added: 2, removed: 0 }), '2 lines added');
});

test('the way to a reply is closed at first and shows text as text', () => {
  const html = workStrip(
    workOf(
      [
        { kind: 'step', text: 'Opened <i>' },
        { kind: 'thought', text: '**Now** pay' },
      ],
      75,
      'browser',
    ),
    'm',
  );
  assert.match(html, /^<details class="turn-step turn-work">/);
  assert.match(html, /Used the browser for 1 min 15 s, 1 step/);
  assert.match(html, /Opened &lt;i&gt;[\s\S]*<strong>Now<\/strong>/);
  assert.equal(workStrip(undefined, 'm'), '');
  assert.equal(lastThought('**One.** Two.'), 'One. Two.');
  assert.ok(lastThought('A long thought. '.repeat(60)).startsWith('A long thought.'));
});

test('the log groups by day, filters and names deleted conversations', () => {
  const now = new Date(2026, 11, 22, 12);
  let state = createRoom(createWorkspace(), { title: 'Trip', agentIds: ['maxelle'] });
  const add = (roomId: string, kind: AuditEntry['kind'], text: string, day: number) =>
    (state = addAudit(
      state,
      { agentId: 'maxelle', roomId },
      [{ kind, text }],
      new Date(2026, 11, day, 9),
    ));
  add('gone', 'answer', 'You said no', 21);
  add(state.rooms[0].id, 'file', 'Made <plan>.md', 22);
  const all = logView(state, 'all', 100, now);
  assert.match(
    all,
    /Today[\s\S]*Made &lt;plan&gt;\.md[\s\S]*Trip[\s\S]*Yesterday[\s\S]*Deleted conversation/,
  );
  assert.doesNotMatch(logView(state, 'file', 100, now), /You said no/);
  assert.match(logView(state, 'all', 1, now), /Show earlier/);
});

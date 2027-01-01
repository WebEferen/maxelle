import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionWork } from '../../../packages/code/github-types.js';
import { copyNote, fixWords, sendForm, workCard } from './views/work-card.js';

const file = (path: string, more = {}) => ({
  path,
  kind: 'modified' as const,
  added: 2,
  removed: 1,
  binary: false,
  secret: false,
  workflow: false,
  ...more,
});
const work = (more: Partial<SessionWork> = {}): SessionWork => ({
  separate: true,
  base: 'main',
  branch: '',
  files: [file('a.ts')],
  stamp: 'abc',
  unsent: true,
  used: { replies: 0, seconds: 0, tokens: 0 },
  proposal: { title: '', body: '' },
  ...more,
});
const none = new Map();

test('the card offers a pull request, then only what was not sent, and nothing after the end', () => {
  const pull = { number: 7, url: 'https://github.com/a/b/pull/7', state: 'open' as const };
  assert.equal(workCard(work({ files: [] }), none, false), '');
  assert.match(workCard(work(), none, false), /Open pull request/);
  assert.match(workCard(work({ pull }), none, false), /not sent yet.*Send changes/s);
  assert.doesNotMatch(workCard(work({ pull, unsent: false }), none, false), /code-work-send/);
  const merged = workCard(work({ pull: { ...pull, state: 'merged' } }), none, false);
  assert.match(merged, /#7 is merged/);
  assert.doesNotMatch(merged, /code-work-send/);
});

test('names of files and words of an agent stay text', () => {
  const bad = '<img src=x>';
  const made = work({ files: [file(bad)], proposal: { title: bad, body: '</textarea>' + bad } });
  assert.doesNotMatch(workCard(made, none, true) + sendForm(made, 'r', 'a/b', ''), /<img/);
  assert.equal(sendForm(made, 'r', 'a/b', '').match(/<\/textarea>/g)?.length, 1);
});

test('files with secrets or workflows have to be looked at before sending', () => {
  assert.doesNotMatch(sendForm(work(), 'r', 'a/b', 'T'), /name="risks"/);
  const risky = work({
    files: [file('.github/workflows/a.yml', { workflow: true }), file('k', { secret: true })],
  });
  const form = sendForm(risky, 'r', 'a/b', 'T');
  assert.match(form, /name="risks" required/);
  assert.match(form, /changes what GitHub Actions runs/);
  assert.match(form, /data-stamp="abc"/);
});

test('a second look is offered, said and turned into a message', () => {
  assert.match(workCard(work(), none, false), /code-work-review/);
  assert.match(workCard(work(), none, false, 'Nova'), /Nova is reading/);
  const findings = [{ path: 'a.ts', line: 4, text: 'Loses <b>.' }];
  const review = { by: 'Nova', findings, unread: 1 };
  const shown = workCard(work({ review }), none, false);
  assert.match(shown, /Nova has 1 remark\. 1 file could not be shown\..*a\.ts:4.*Loses &lt;b&gt;/s);
  assert.equal(
    fixWords(review),
    'Look at these remarks and fix those that are right:\n- a.ts:4: Loses <b>.',
  );
  const clean = workCard(work({ review: { ...review, findings: [], unread: 0 } }), none, false);
  assert.match(clean, /Nova found nothing wrong\./);
  assert.doesNotMatch(clean, /code-work-fix/);
});

test('what the replies took is shown, without tokens nobody counted', () => {
  const used = { replies: 3, seconds: 240, tokens: 41_200 };
  assert.match(workCard(work({ used }), none, false), /3 replies · 4 min · 41k tokens/);
  const silent = workCard(work({ used: { ...used, replies: 1, tokens: 0 } }), none, false);
  assert.match(silent, /1 reply · 4 min</);
});

test('a copy that could not be made says why and can be tried again', () => {
  assert.match(copyNote(true, ''), /role="status"/);
  assert.match(copyNote(false, 'No <b>'), /No &lt;b&gt;.*code-work-again/s);
  assert.equal(copyNote(false, ''), '');
});

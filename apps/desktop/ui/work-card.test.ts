import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionWork } from '../../../packages/code/github-types.js';
import { copyNote, sendForm, workCard } from './views/work-card.js';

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

test('a copy that could not be made says why and can be tried again', () => {
  assert.match(copyNote(true, ''), /role="status"/);
  assert.match(copyNote(false, 'No <b>'), /No &lt;b&gt;.*code-work-again/s);
  assert.equal(copyNote(false, ''), '');
});

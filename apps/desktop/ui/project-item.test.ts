import assert from 'node:assert/strict';
import { test } from 'node:test';
import type * as core from '@maxelle/core';
import type { ProjectItem, ProjectPullView } from '../../../packages/code/github-types.js';
import { itemPage, journal, patchLines, type ItemShown } from './views/project-item.js';

const now = new Date('2027-01-01T10:00:00.000Z');
const project: core.Project = {
  id: 'p1',
  name: 'maxelle',
  repo: 'moxxy/maxelle',
  branch: 'main',
  roomIds: [],
  createdAt: now.toISOString(),
};
const item: ProjectItem = {
  kind: 'pull',
  number: 4,
  title: 'Keep <b>order</b>',
  author: 'kim',
  state: 'open',
  body: '![x](https://evil.example/p.png) <img src=x onerror=alert(1)>',
  comments: [],
  cut: false,
};
const pull: ProjectPullView = {
  head: 'a'.repeat(40),
  branch: 'fix',
  base: 'main',
  draft: false,
  fork: true,
  own: false,
  merge: 'ready',
  ways: ['squash'],
  mayWrite: true,
  checks: [{ name: 'CI', state: 'failed' }],
  files: [
    {
      path: 'a.ts',
      from: '',
      kind: 'modified',
      added: 1,
      removed: 1,
      patch: '@@ -3,2 +3,2 @@ f()\n same\n-<old>\n+new\n\\ No newline at end of file',
    },
  ],
  more: false,
  reviews: [],
  remarks: [],
  room: '',
};
const shown = (more: Partial<ItemShown> = {}): ItemShown => ({
  project,
  number: 4,
  kind: 'pull',
  title: '',
  item,
  pull,
  opened: new Set(['a.ts']),
  line: undefined,
  remarks: [],
  reading: undefined,
  verdict: 'comment',
  reply: { text: '', turn: 0, by: '' },
  helper: { name: 'Nova', where: 'OpenAI' },
  working: '',
  problem: '',
  ...more,
});

test('lines of a patch are counted as GitHub counts them', () => {
  assert.deepEqual(
    patchLines(pull.files[0]!.patch).map(({ kind, line, side }) => [kind, line, side]),
    [
      ['hunk', 0, 'new'],
      ['same', 3, 'new'],
      ['removed', 4, 'old'],
      ['added', 4, 'new'],
    ],
  );
});

test('what other people wrote is shown as text and loads nothing', () => {
  const html = itemPage(shown(), now);
  assert.doesNotMatch(html, /<img|<b>order|<old>/);
  assert.match(html, /&lt;old&gt;/);
  assert.match(html, /data-action="item-merge"/);
  assert.match(html, /Some checks failed/);
});

test('only what can be done is offered', () => {
  const page = (more: Partial<ProjectPullView>) =>
    itemPage(shown({ pull: { ...pull, ...more } }), now);
  for (const more of [{ draft: true }, { merge: 'conflict' as const }, { mayWrite: false }])
    assert.doesNotMatch(page(more), /item-merge/);
  assert.doesNotMatch(page({ own: true }), /item-verdict/);
  assert.match(page({ room: 'r1' }), /item-fix/);
  const over = itemPage(shown({ item: { ...item, state: 'merged' } }), now);
  assert.doesNotMatch(over, /project-reply|item-merge|item-close/);
});

test('a comment an agent helped with says so, unless the person turned it off', () => {
  const reply = { text: 'Hi', turn: 1, by: 'Nova' };
  assert.match(itemPage(shown({ reply }), now), /Written with an agent in Maxelle/);
  assert.doesNotMatch(itemPage(shown(), now), /Written with an agent/);
  const quiet = itemPage(shown({ reply, project: { ...project, unsigned: true } }), now);
  assert.doesNotMatch(quiet, /Written with an agent/);
});

test('the journal tells what went out and who prepared it', () => {
  const log = [
    { at: now.toISOString(), what: 'merged', number: 4, title: 'A <fix>', by: 'Nova' } as const,
  ];
  const html = journal({ ...project, log }, now);
  assert.match(html, /Merged #4 A &lt;fix&gt;/);
  assert.match(html, /prepared by Nova/);
});

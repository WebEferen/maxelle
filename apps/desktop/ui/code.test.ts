import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as core from '@maxelle/core';
import { highlightChats } from './mention-text.js';
import { desktopShell } from './navigation.js';
import { mentionChips, chatTitles } from './views/chat-cards.js';
import { codeView, repoList, type CodeShown } from './views/code.js';

const now = new Date('2027-01-01T10:00:00.000Z');
const at = now.toISOString();
const ready = {
  git: { found: true, version: '2.50.1' },
  gh: { found: true, version: '2.91.0', account: 'mira', plain: false },
  brew: true,
  token: '',
  using: 'gh' as const,
  installing: false,
};
const bare = {
  ...ready,
  gh: { found: false, version: '', account: '', plain: false },
  using: '' as const,
};
function workspace() {
  let state = core.createWorkspace();
  state = core.createRoom(state, {
    id: 'r1',
    title: 'Fix <login>',
    agentIds: ['maxelle'],
    createdAt: at,
  });
  state = core.addProject(state, { id: 'p1', name: 'maxelle', repo: 'moxxy/maxelle' }, now);
  return core.addProjectRoom(state, 'p1', 'r1');
}
const shown = (more: Partial<CodeShown> = {}): CodeShown => ({
  allowed: true,
  setup: ready,
  connect: false,
  project: undefined,
  places: new Map(),
  boards: new Map(),
  tab: 'issues',
  working: '',
  problem: '',
  busy: 0,
  item: '',
  phone: false,
  flows: { asks: '', list: '' },
  ...more,
});

test('Code is a page of Premium, and nothing of a project shows without it', () => {
  const html = codeView(workspace(), shown({ allowed: false }), now);
  assert.match(html, /data-action="premium"/);
  assert.doesNotMatch(html, /moxxy/);
});

test('the setup says what is missing and always leaves another way', () => {
  const page = (setup: CodeShown['setup']) =>
    codeView(workspace(), shown({ connect: true, setup }), now);
  assert.match(page(bare), /data-action="code-install"/);
  assert.match(page({ ...bare, brew: false }), /Open cli\.github\.com/);
  for (const setup of [
    bare,
    { ...bare, brew: false },
    { ...bare, gh: { ...ready.gh, account: '' } },
  ])
    assert.match(page(setup), /data-action="code-token"/);
  assert.match(page({ ...bare, installing: true }), /data-action="code-cancel"/);
  const waiting = { ...bare, gh: { ...ready.gh, account: '' } };
  assert.match(
    page({ ...waiting, login: { code: 'AB12-CD34', url: 'https://github.com/login/device' } }),
    /AB12-CD34/,
  );
  assert.match(page({ ...ready, gh: { ...ready.gh, plain: true } }), /not encrypted/);
  assert.match(page({ ...bare, token: 'mira', using: 'token' }), /Signed in as mira with a token/);
});

test('a project shows its conversations and what waits on GitHub, written by strangers', () => {
  const state = workspace();
  const board = {
    issues: [
      {
        number: 12,
        title: '<img src=x onerror=alert(1)>',
        author: 'bo',
        labels: ['<b>bug</b>'],
        comments: 1,
        updatedAt: at,
      },
    ],
    pulls: [],
    runs: [],
    more: { issues: true, pulls: false },
    at,
  };
  const html = codeView(
    state,
    shown({ project: state.projects![0], boards: new Map([['p1', board]]) }),
    now,
  );
  assert.doesNotMatch(html, /<img src=x|<b>bug|<login>/);
  assert.match(html, /data-action="project-chat" data-id="issue:p1\.12"/);
  assert.match(html, /1 comment ·|1 comment /);
  assert.match(html, /Copy it from GitHub/);
  const there = { project: 'p1', path: '/Users/x/maxelle', there: true, repo: '', branch: 'main' };
  const local = codeView(
    state,
    shown({ project: state.projects![0], places: new Map([['p1', there]]), setup: bare }),
    now,
  );
  assert.doesNotMatch(local, /Copy it from GitHub/);
  assert.match(local, /data-action="code-connect"/);
});

test('repositories that are projects already are not offered again', () => {
  const repo = (name: string) => ({ repo: name, private: true, about: '', pushedAt: at });
  const html = repoList([repo('Moxxy/Maxelle'), repo('moxxy/site')], workspace().projects!);
  assert.match(html, /moxxy\/site/);
  assert.doesNotMatch(html, /Moxxy\/Maxelle/);
});

test('Code is in the menu only when asked for', () => {
  assert.doesNotMatch(desktopShell('home', false, ''), /data-id="code"/);
  assert.match(
    desktopShell('code', false, '', '', 'premium', Infinity, false, true),
    /data-id="code"[^>]*aria-current="page"/,
  );
});

test('a sent "&" becomes a chip, for projects, their conversations and issues', () => {
  const state = workspace();
  const message = {
    mentions: [
      { kind: 'project', id: 'p1', title: 'maxelle' },
      { kind: 'issue', id: 'p1.12', title: 'maxelle #12' },
      { kind: 'issue', id: 'gone.1', title: 'gone #1' },
    ],
  } as unknown as core.Message;
  const chips = mentionChips(message, chatTitles(state), () => false);
  const html = highlightChats('It&#39;s &amp;maxelle #12 in &amp;maxelle, not &amp;gone #1', chips);
  assert.match(html, /data-id="issue:p1\.12">&amp;maxelle #12<\/button> in <button/);
  assert.match(html, /data-id="project:p1">&amp;maxelle<\/button>, not &amp;gone #1/);
});

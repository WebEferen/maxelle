import assert from 'node:assert/strict';
import test from 'node:test';
import type { CodeChat, CodeProcess } from '../../../packages/code/types.js';
import { CodePane, localPage } from './code-pane.js';
import { treeRows } from './views/code-pane.js';

test('only an address on this computer is previewed', () => {
  assert.equal(localPage('3000'), 'http://localhost:3000/');
  assert.equal(localPage('127.0.0.1:8080/a'), 'http://127.0.0.1:8080/a');
  assert.equal(localPage('http://[::1]:5173'), 'http://[::1]:5173/');
  for (const typed of [
    'https://example.com',
    'localhost.example.com',
    'http://localhost@example.com',
    'http://localhost:47831/v1/code/state',
    '127.0.0.1:11434',
    'file:///etc/passwd',
  ])
    assert.equal(localPage(typed), '', typed);
});

test('the tree shows folders first and only what the open ones hold', () => {
  const files = ['z.js', 'a/b/c.js', 'a/d.js'];
  const names = (open: string[]) => treeRows(files, new Set(open)).map((row) => row.path);
  assert.deepEqual(names([]), ['a', 'z.js']);
  assert.deepEqual(names(['a']), ['a', 'a/b', 'a/d.js', 'z.js']);
  assert.deepEqual(names(['a', 'a/b']), ['a', 'a/b', 'a/b/c.js', 'a/d.js', 'z.js']);
});

const chat = (more: Partial<CodeChat>): CodeChat => ({
  id: 'c',
  title: 'Chat',
  state: 'running',
  updatedAt: '2026-01-01T00:00:00Z',
  project: 'p',
  where: 'here',
  agent: '',
  reason: '',
  messages: [],
  changes: [],
  processes: [],
  ...more,
});
const server: CodeProcess = {
  id: 's',
  chat: 'c',
  project: 'p',
  name: 'dev',
  command: 'npm run dev',
  state: 'running',
  startedAt: '2026-01-01T00:00:00Z',
  url: 'http://localhost:3000/',
  output: '',
};

function pane(t: test.TestContext, width = 1440) {
  const before = globalThis.innerWidth;
  globalThis.innerWidth = width;
  t.after(() => void (globalThis.innerWidth = before));
  let open: CodeChat = chat({});
  const made = new CodePane(
    {
      step: async () => ({ files: [] }) as never,
      chat: () => open,
      here: () => true,
      root: {} as HTMLElement,
      render: () => {},
      patch: () => {},
      refresh: async () => {},
      modal: () => {},
      close: () => {},
      notice: () => {},
      announce: () => {},
      fail: assert.fail,
    },
    { native: false, show: async () => '', outside: async () => {} },
  );
  return {
    pane: made,
    update: (more: Partial<CodeChat>) => made.update((open = chat(more))),
    tab: () =>
      /aria-selected="true" data-action="code-tab" data-id="(\w+)"/.exec(made.html(open))?.[1],
  };
}

test('a printed address opens the preview, and a review opens the changes', async (t) => {
  const { pane: side, update, tab } = pane(t);
  assert.equal(await update({}), false);
  assert.equal(await update({ processes: [server] }), true);
  assert.equal(tab(), 'preview');
  await update({ state: 'review', processes: [server] });
  assert.equal(tab(), 'changes');
  assert.equal(side.open('c'), true);
});

test('the pane keeps the tab the person chose and stays closed once closed', async (t) => {
  const { pane: side, update, tab } = pane(t);
  await update({});
  await side.action('code-tab', 'files');
  await update({ processes: [server] });
  assert.equal(tab(), 'files');
  assert.match(side.html(chat({})), /a new address/);
  await side.action('code-pane', 'close');
  await update({ state: 'review' });
  assert.equal(side.open('c'), false);
});

test('a narrow window is not covered by itself', async (t) => {
  const { pane: side, update } = pane(t, 800);
  await update({ processes: [server] });
  await update({ state: 'review', processes: [server] });
  assert.equal(side.open('c'), false);
});

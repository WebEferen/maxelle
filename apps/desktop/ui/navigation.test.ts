import assert from 'node:assert/strict';
import test from 'node:test';
import { desktopShell } from './navigation.js';
import type { Page } from './types.js';

test('exactly one tab is marked on every page, Dashboard first', () => {
  const marked = (page: Page) =>
    [...desktopShell(page, false, '').matchAll(/data-id="(\w+)"[^>]*aria-current="page"/g)].map(
      ([, id]) => id,
    );
  assert.deepEqual(marked('home'), ['home']);
  assert.deepEqual(marked('team'), ['team']);
  assert.deepEqual(marked('room'), ['chats']);
  assert.match(desktopShell('home', false, ''), /<nav[^>]*><div[^>]*><button[^>]*data-id="home"/);
});

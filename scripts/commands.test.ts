import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

const desktop = new URL('../../apps/desktop/', import.meta.url);
const read = (path: string) => readFile(new URL(path, desktop), 'utf8');
const names = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[1]);
const permissionOf = (command: string) =>
  command.startsWith('plugin:window|')
    ? `core:window:allow-${command.split('|')[1].replaceAll('_', '-')}`
    : `allow-${command.replaceAll('_', '-')}`;

// A command that misses one of these lists builds fine and fails only in the real app.
test('every command of the UI is registered, listed and allowed for its window', async () => {
  const handler = /generate_handler!\[([^\]]*)\]/.exec(await read('src-tauri/src/main.rs'));
  const registered = names(handler?.[1] ?? '', /(\w+)\s*,/g);
  const build = /\.commands\(&\[([^\]]*)\]/.exec(await read('src-tauri/build.rs'));
  const listed = names(build?.[1] ?? '', /"(\w+)"/g);
  assert.ok(registered.length > 0 && listed.length > 0);
  assert.deepEqual([...registered].sort(), [...listed].sort(), 'main.rs and build.rs differ');

  const allowed = new Map<string, Set<string>>();
  for (const file of await readdir(new URL('src-tauri/capabilities/', desktop))) {
    const capability = JSON.parse(await read(`src-tauri/capabilities/${file}`)) as {
      windows: string[];
      permissions: string[];
    };
    for (const permission of capability.permissions) {
      if (!permission.startsWith('core:'))
        assert.ok(
          registered.some((command) => permissionOf(command) === permission),
          `${file}: ${permission} names no command`,
        );
      for (const window of capability.windows)
        allowed.set(window, (allowed.get(window) ?? new Set()).add(permission));
    }
  }

  const bridge = (await readdir(new URL('bridge/', desktop)))
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .map((file) => `bridge/${file}`);
  for (const [window, files] of [
    ['main', bridge],
    ['focus', ['ui/focus-window.ts']],
    ['control', ['ui/banner.ts']],
  ] as const) {
    for (const file of files) {
      const called = names(await read(file), /\b(?:call|callVoid|invoke\?\.)\(\s*'([^']+)'/g);
      for (const command of called)
        assert.ok(
          allowed.get(window)?.has(permissionOf(command)),
          `${file}: ${command} is not allowed for the ${window} window`,
        );
    }
  }
});

// Tauri gives a style element a nonce, and then the window ignores every style attribute.
test('the page of the app has no style element', async () => {
  assert.doesNotMatch(await read('ui/index.html'), /<style/);
});

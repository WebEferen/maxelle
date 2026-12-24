import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { fakeHost } from './harness/host.js';

test('the test host answers every command of the desktop host, and no other', async () => {
  const main = await readFile(
    new URL('../../../apps/desktop/src-tauri/src/main.rs', import.meta.url),
    'utf8',
  );
  const list = /generate_handler!\[([^\]]*)\]/.exec(main)?.[1] ?? '';
  const registered = [...list.matchAll(/(\w+)\s*,/g)].map((found) => found[1]);
  const fake = fakeHost({ origin: '', token: '' } as never, { workspace: null });
  assert.ok(registered.length > 0);
  assert.deepEqual(Object.keys(fake.commands).sort(), registered.sort());
});

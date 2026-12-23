import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hasGoogleApp, readGoogleApp } from './google-app.js';

test('the Google app comes from a packaged file, and without a whole one there is none', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'maxelle-google-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const file = join(folder, 'google-app.json');
  assert.equal(hasGoogleApp(readGoogleApp(file)), false);
  await writeFile(file, '{"clientId":"id"}');
  assert.equal(hasGoogleApp(readGoogleApp(file)), false);
  await writeFile(file, '{"clientId":"id","clientSecret":"s"}');
  assert.deepEqual(readGoogleApp(file), { clientId: 'id', clientSecret: 's' });
});

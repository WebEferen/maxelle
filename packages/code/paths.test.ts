import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { isSecretPath, toolPath } from './paths.js';

test('paths stay inside the copy', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'mx-paths-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const copy = join(base, 'copy');
  await mkdir(join(copy, 'src'), { recursive: true });
  await mkdir(join(copy, '.git'));
  await writeFile(join(copy, 'src', 'a.ts'), 'a');
  await writeFile(join(copy, '.env'), 'TOKEN=1');
  await writeFile(join(base, 'outside.txt'), 'no');
  await symlink(base, join(copy, 'up'));
  await symlink(join(base, 'outside.txt'), join(copy, 'leak.txt'));
  await symlink(join(base, 'not-yet.txt'), join(copy, 'dangling'));
  await symlink('.git', join(copy, 'history'));
  await symlink('.env', join(copy, 'settings'));

  assert.ok((await toolPath(copy, 'src/a.ts')).endsWith('a.ts'));
  assert.ok((await toolPath(copy, 'src/new/b.ts')).endsWith('b.ts'));
  for (const path of [
    '../outside.txt',
    'src/../../outside.txt',
    '/etc/passwd',
    '~/x',
    'C:/x',
    'a\\..\\b',
    'up/outside.txt',
    'up/new.txt',
    'leak.txt',
    'dangling',
    '.git/config',
    '.GIT/hooks/pre-commit',
    '.Git',
    'git~1/config',
    '.git./config',
    '.g\u200cit/config',
    'src/.git/x',
    'history/config',
    '',
  ])
    await assert.rejects(toolPath(copy, path), /./, JSON.stringify(path));
  for (const path of ['.env', '.ENV.local', 'settings', 'certs/a.pem', 'id_ed25519', '.ssh/config'])
    await assert.rejects(toolPath(copy, path), /secrets/, path);
});

test('secrets are told by their names', () => {
  for (const path of ['.env', 'a/.env.production', 'x.key', 'credentials.json', '.npmrc'])
    assert.ok(isSecretPath(path), path);
  for (const path of ['.env.example', 'src/credentials.ts', 'keys.md', 'environment.ts'])
    assert.ok(!isSecretPath(path), path);
});

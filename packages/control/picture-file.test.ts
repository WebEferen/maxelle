import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { pictureFile } from './picture-file.js';

test('a screenshot lands in a folder of the person and replaces nothing', async (t) => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'maxelle-home-')));
  t.after(() => rm(home, { recursive: true, force: true }));
  const now = new Date('2026-12-22T14:05');
  const file = (folder: string, name = 'plan') => pictureFile(folder, name, { home, now });

  assert.equal(await file('', ''), join(home, 'Desktop', 'Screenshot 2026-12-22 14.05.png'));
  assert.equal(await file('~/Documents/Raporty'), join(home, 'Documents', 'Raporty', 'plan.png'));
  await writeFile(join(home, 'Desktop', 'plan.png'), '');
  assert.equal(await file(join(home, 'Desktop'), 'plan.png'), join(home, 'Desktop', 'plan 2.png'));
  assert.equal(await file('Desktop', '../../a:b'), join(home, 'Desktop', 'a b.png'));

  await mkdir(join(home, '.ssh'));
  await symlink(tmpdir(), join(home, 'away'), 'junction');
  await symlink(join(home, '.ssh'), join(home, 'keys'), 'junction');
  for (const folder of ['../other', '/etc', '.ssh', 'Documents/../..', 'away', 'keys', 'away/new'])
    await assert.rejects(file(folder), /only in the folders of the user/, folder);
});

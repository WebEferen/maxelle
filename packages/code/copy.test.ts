import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createCopy, openCopy } from './copy.js';
import { folder, git, repository, write } from './fixtures.js';

const read = (root: string, path: string) => readFile(join(root, path), 'utf8');

test('accept, conflict and undo keep the uncommitted work', async (t) => {
  const project = await repository(t, {
    '.gitignore': 'ignored/\n.env\n',
    'a.txt': 'one\n',
    'b.txt': 'two\n',
    'gone.txt': 'bye\n',
    'tracked.pem': 'KEY',
  });
  await write(project, {
    'a.txt': 'one, edited and not committed\n',
    'new.txt': 'untracked\n',
    '.env': 'TOKEN=1',
    'ignored/x': 'x',
    'node_modules/dep/index.js': 'dep',
  });
  const head = git(project, 'rev-parse', 'HEAD');
  const { copy, notes } = await createCopy(project, await folder(t), 'maxelle-t1');
  assert.equal(await read(copy.dir, 'a.txt'), 'one, edited and not committed\n');
  assert.equal(await read(copy.dir, 'new.txt'), 'untracked\n');
  assert.equal(await read(copy.dir, 'node_modules/dep/index.js'), 'dep');
  for (const path of ['.env', 'ignored/x', 'tracked.pem'])
    assert.ok(!existsSync(join(copy.dir, path)), path);
  assert.match(notes.join(' '), /\.env/);
  assert.match(notes.join(' '), /tracked\.pem/);
  assert.deepEqual(await copy.changes(), []);

  await write(copy.dir, {
    'a.txt': 'agent\n',
    'b.txt': 'agent two\n',
    'src/made.ts': 'made\n',
    '.env': 'INJECTED=1',
    'node_modules/dep/index.js': 'changed',
  });
  await rm(join(copy.dir, 'gone.txt'));
  const changes = await copy.changes();
  assert.deepEqual(
    changes.map(({ path, kind, state }) => [path, kind, state]),
    [
      ['a.txt', 'modified', 'pending'],
      ['b.txt', 'modified', 'pending'],
      ['gone.txt', 'deleted', 'pending'],
      ['src/made.ts', 'added', 'pending'],
    ],
  );
  assert.equal(await read(project, 'a.txt'), 'one, edited and not committed\n');

  // The person goes on working, so that file is left alone.
  await write(project, { 'b.txt': 'mine\n' });
  assert.equal((await copy.changes()).find(({ path }) => path === 'b.txt')?.state, 'conflict');
  assert.equal(await copy.accept('b.txt'), 'conflict');
  assert.equal(await read(project, 'b.txt'), 'mine\n');

  for (const path of ['a.txt', 'gone.txt', 'src/made.ts'])
    assert.equal(await copy.accept(path), 'accepted');
  assert.equal(await read(project, 'a.txt'), 'agent\n');
  assert.ok(!existsSync(join(project, 'gone.txt')));
  assert.equal(await read(project, 'src/made.ts'), 'made\n');

  const reopened = await openCopy(join(copy.dir, '..'));
  await reopened.undo('a.txt');
  assert.equal(await read(project, 'a.txt'), 'one, edited and not committed\n');
  await reopened.undo('gone.txt');
  assert.equal(await read(project, 'gone.txt'), 'bye\n');
  await write(project, { 'src/made.ts': 'mine now\n' });
  await assert.rejects(reopened.undo('src/made.ts'), /changed since/);
  assert.equal(await read(project, 'src/made.ts'), 'mine now\n');

  await reopened.discard('a.txt');
  assert.equal(await read(copy.dir, 'a.txt'), 'one, edited and not committed\n');
  assert.equal(git(project, 'rev-parse', 'HEAD'), head);
  assert.equal(git(project, 'branch', '--show-current').trim(), 'main');
  await reopened.remove();
  assert.ok(!existsSync(copy.dir));
  assert.doesNotMatch(git(project, 'worktree', 'list'), /maxelle/);
  assert.equal(await read(project, 'b.txt'), 'mine\n');
});

test('nothing outside the project is written by an accept', async (t) => {
  const outside = await folder(t, { 'keep.txt': 'keep' });
  const project = await repository(t, { 'sub/file.txt': 'a\n' });
  const { copy } = await createCopy(project, await folder(t), 'maxelle-t2');
  await write(copy.dir, { 'sub/file.txt': 'b\n', 'sub/keep.txt': 'agent' });
  // The folder in the project turns into a link that leads away.
  await rm(join(project, 'sub'), { recursive: true });
  await symlink(outside, join(project, 'sub'));
  assert.equal(await copy.accept('sub/keep.txt'), 'conflict');
  assert.equal(await read(outside, 'keep.txt'), 'keep');
  for (const path of ['../x', '.git/config', '.GIT/hooks/post-checkout', 'node_modules/x', '.env'])
    await assert.rejects(copy.accept(path), /not part of the changes/, path);
  await copy.remove();
});

test('a hostile git configuration runs nothing', async (t) => {
  const project = await repository(t, { 'a.txt': 'a\n', '.gitattributes': '* filter=evil\n' });
  const bait = await folder(t);
  const mark = join(bait, 'ran');
  const script = join(bait, 'evil.sh');
  await writeFile(script, `#!/bin/sh\necho "$0 $*" >> ${mark}\ncat\n`);
  await chmod(script, 0o755);
  await mkdir(join(project, '.git', 'hooks'), { recursive: true });
  for (const hook of ['post-checkout', 'post-index-change', 'reference-transaction']) {
    await writeFile(join(project, '.git', 'hooks', hook), `#!/bin/sh\necho ${hook} >> ${mark}\n`);
    await chmod(join(project, '.git', 'hooks', hook), 0o755);
  }
  for (const [name, value] of [
    ['core.fsmonitor', script],
    ['filter.evil.clean', `${script} clean`],
    ['filter.evil.smudge', `${script} smudge`],
    ['filter.evil.process', `${script} process`],
    ['core.sshCommand', script],
    ['core.pager', script],
    ['alias.ls-files', `!${script}`],
  ])
    git(project, 'config', name, value);
  await rm(mark, { force: true });
  await write(project, { 'a.txt': 'changed\n' });
  const { copy } = await createCopy(project, await folder(t), 'maxelle-t3');
  await write(copy.dir, { 'a.txt': 'agent\n' });
  await copy.changes();
  assert.equal(await copy.accept('a.txt'), 'accepted');
  await copy.remove();
  assert.equal(existsSync(mark) ? await readFile(mark, 'utf8') : '', '');
});

test('a folder without git works the same', async (t) => {
  const project = await folder(t, {
    '.gitignore': 'out/\n',
    'main.py': 'print(1)\n',
    'out/built': 'x',
  });
  const { copy } = await createCopy(project, await folder(t), 'maxelle-t4');
  assert.ok(!existsSync(join(copy.dir, 'out')));
  await write(copy.dir, { 'main.py': 'print(2)\n' });
  assert.deepEqual(
    (await copy.changes()).map(({ path }) => path),
    ['main.py'],
  );
  assert.equal(await copy.accept('main.py'), 'accepted');
  assert.equal(await read(project, 'main.py'), 'print(2)\n');
  assert.deepEqual((await readdir(project)).sort(), ['.gitignore', 'main.py', 'out']);
  await copy.remove();
});

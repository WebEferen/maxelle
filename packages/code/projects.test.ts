import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { openVault } from '../integrations/vault.js';
import { folder, git, repository, write } from './fixtures.js';
import { createFolders, type FolderView } from './folders.js';
import type { ProjectPlace } from './github-types.js';
import { createProjects } from './projects.js';

const token = 'github_pat_11ABCDEF0123456789secret';

async function setup(t: TestContext) {
  const data = await folder(t);
  const home = await folder(t);
  const remotes = await folder(t);
  const source = await repository(t, { 'a.txt': 'one\n' });
  git(remotes, 'clone', '-q', '--bare', source, join(remotes, 'tess', 'app.git'));
  const folders = createFolders({
    dir: join(data, 'folders'),
    appData: data,
    reply: async () => ({ text: '' }),
  });
  const projects = createProjects({
    dir: join(data, 'code'),
    folders,
    vault: openVault(undefined as never),
    fetch: (async () => Response.json({ login: 'tess' })) as typeof fetch,
    programs: [],
    home,
    remote: remotes + '/',
  });
  t.after(() => Promise.all([projects.close(), folders.close()]));
  const act = <T = ProjectPlace>(step: string, body: Record<string, unknown> = {}) =>
    projects.act(step, body) as Promise<T>;
  const places = async () => (await act<{ places: ProjectPlace[] }>('places')).places;
  return { data, home, act, places, projects };
}

test('a new project gets a free folder with Git and a README', async (t) => {
  const { home, act } = await setup(t);
  const first = await act('create', { project: 'p1', name: '../My: app' });
  assert.deepEqual(first, {
    project: 'p1',
    path: join(home, 'Maxelle', 'My app'),
    there: true,
    repo: '',
    branch: 'main',
  });
  assert.equal(await readFile(join(first.path, 'README.md'), 'utf8'), '# My app\n');
  const second = await act('create', { project: 'p2', name: 'My app' });
  assert.equal(second.path, join(home, 'Maxelle', 'My app 2'));
});

test('a clone keeps nothing of the sign-in, and a failed one leaves no folder', async (t) => {
  const { data, home, act } = await setup(t);
  await act('token', { value: token });
  const cloned = await act('clone', { project: 'p1', repo: 'tess/app' });
  assert.equal(cloned.path, join(home, 'Maxelle', 'app'));
  assert.equal(await readFile(join(cloned.path, 'a.txt'), 'utf8'), 'one\n');
  const config = await readFile(join(cloned.path, '.git', 'config'), 'utf8');
  assert.doesNotMatch(config, /secret|extraheader|helper|Authorization/i);
  for (const entry of await readdir(data, { withFileTypes: true, recursive: true }))
    if (entry.isFile())
      assert.doesNotMatch(await readFile(join(entry.parentPath, entry.name), 'utf8'), /secret/);

  await assert.rejects(act('clone', { project: 'p2', repo: 'tess/none' }), /could not be copied/);
  assert.equal(existsSync(join(home, 'Maxelle', 'none')), false);
});

test('only a Git repository can be attached, and its top is taken', async (t) => {
  const { act, places } = await setup(t);
  const plain = await folder(t, { 'a.txt': '' });
  await assert.rejects(act('folder', { project: 'p1', path: plain }), /not a Git repository/);

  const root = await repository(t, { 'src/a.txt': 'one\n' });
  git(root, 'remote', 'add', 'origin', 'git@github.com:tess/app.git');
  const place = await act('folder', { project: 'p1', path: join(root, 'src') });
  assert.deepEqual(place, {
    project: 'p1',
    path: root,
    there: true,
    repo: 'tess/app',
    branch: 'main',
  });

  const moved = root + '-moved';
  await rename(root, moved);
  assert.deepEqual(await places(), [{ ...place, there: false, repo: '', branch: '' }]);
  await assert.rejects(act('session', { project: 'p1', room: 'r1' }), /moved or deleted/);
  await rename(moved, root);

  await act('forget', { project: 'p1' });
  assert.deepEqual(await places(), []);
  assert.equal(existsSync(join(root, 'src', 'a.txt')), true);
});

test('a session gives the chat the folder of the project', async (t) => {
  const { act } = await setup(t);
  const root = await repository(t, { 'a.txt': 'one\n' });
  await write(root, { 'b.txt': '' });
  await act('folder', { project: 'p1', path: root });
  const view = await act<FolderView>('session', { project: 'p1', room: 'r1' });
  assert.equal(view.folder?.path, root);
  assert.deepEqual(view.changes, []);
  await assert.rejects(act('session', { project: 'p2', room: 'r1' }), /no folder/);
});

test('unknown steps, fields and values are refused', async (t) => {
  const { act } = await setup(t);
  await assert.rejects(act('push'), /Unknown step/);
  await assert.rejects(act('setup', { value: 'x' }), /Invalid/);
  for (const repo of ['a', 'a/..', 'a/.', '-a/b', 'a/b/c', 'a/b?x=1'])
    await assert.rejects(act('board', { project: 'p', repo }), /Invalid/, repo);
  await assert.rejects(act('item', { repo: 'a/b', number: '1' }), /Invalid/);
  await assert.rejects(act('token', { value: 'a b' }), /Invalid/);
});

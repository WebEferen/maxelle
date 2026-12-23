import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import {
  chmod,
  copyFile,
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { diffCount, diffLines } from '../core/diff.js';
import { git } from './git.js';
import { isGitName, isSecretPath, realWithin, Refused, within } from './paths.js';
import type { CodeChange, CodeDiff, CodeDiffLine } from './types.js';

const maxFiles = 20_000;
const maxBytes = 800 * 1024 * 1024;
const maxText = 1024 * 1024;
const maxShown = 3000;
const context = 3;

interface Entry {
  hash: string;
  exec: boolean;
  size: number;
  /** Of the file in the copy, to tell an untouched file without reading it. */
  mtime: number;
  link?: boolean;
  /** Of the person's file when it was brought in. */
  src?: number;
}
interface Manifest {
  project: string;
  /** The copy is a git worktree of the project. */
  repo: boolean;
  /** The repository's own folder, which is elsewhere when the project is a worktree itself. */
  git: string;
  dir: string;
  base: Record<string, Entry>;
  accepted: Record<string, { before: Entry | null; after: Entry | null }>;
  /** What the installed packages were when they were cloned. */
  packages?: string;
}

const hashOf = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

export const skipped = (path: string): boolean =>
  path
    .split('/')
    .some((part) => isGitName(part) || part === 'node_modules' || part === '..' || part === '') ||
  isSecretPath(path);

async function entryAt(path: string): Promise<Entry | 'folder' | null> {
  const found = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  });
  if (!found) return null;
  const about = { size: found.size, mtime: found.mtimeMs };
  if (found.isSymbolicLink())
    return { ...about, hash: hashOf(await readlink(path)), exec: false, link: true };
  if (!found.isFile()) return 'folder';
  return { ...about, hash: hashOf(await readFile(path)), exec: (found.mode & 0o100) !== 0 };
}

const same = (a: Entry | 'folder' | null, b: Entry | null): boolean =>
  a === null || b === null
    ? a === b
    : a !== 'folder' && a.hash === b.hash && a.exec === b.exec && !a.link === !b.link;

/** A clone where the file system can, so a copy costs almost nothing on APFS. */
async function place(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  await rm(to, { force: true });
  await copyFile(from, to, constants.COPYFILE_FICLONE);
}

async function walk(root: string, folder = '', found: string[] = []): Promise<string[]> {
  for (const entry of await readdir(join(root, folder), { withFileTypes: true })) {
    const path = folder ? `${folder}/${entry.name}` : entry.name;
    if (isGitName(entry.name) || entry.name === 'node_modules') continue;
    if (entry.isDirectory()) await walk(root, path, found);
    else found.push(path);
    if (found.length > maxFiles) break;
  }
  return found;
}

const listed = (output: string): string[] => output.split('\0').filter((path) => path);

/** Files of a folder as `.gitignore` sees them, through a git folder of the app's own. */
async function unignored(taskDir: string, folder: string): Promise<string[]> {
  const store = join(taskDir, 'ignore.git');
  try {
    if (!existsSync(store)) await git(['init', '-q', '--bare', store], { cwd: taskDir, own: true });
    return listed(
      await git(
        ['--git-dir', store, '--work-tree', folder, 'ls-files', '-z', '-o', '--exclude-standard'],
        { cwd: folder, own: true },
      ),
    );
  } catch {
    return walk(folder);
  }
}

/** True when the folder is the top of a git repository that has a commit. */
export async function isRepository(project: string): Promise<boolean> {
  try {
    const top = await git(['rev-parse', '--show-toplevel'], { cwd: project });
    await git(['rev-parse', '--verify', '-q', 'HEAD'], { cwd: project });
    return (await realpath(top.trim())) === project;
  } catch {
    return false;
  }
}

/** Installed packages are cloned, so the project runs in the copy and the original stays as it is. */
async function cloneFolder(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  if (process.platform === 'darwin')
    await new Promise<void>((done, fail) => {
      execFile('/bin/cp', ['-Rc', from, to], (error) => (error ? fail(error) : done()));
    });
  else
    await cp(from, to, {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
}

async function packageFolders(root: string, folder = '', depth = 0): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(root, folder), { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || isGitName(entry.name)) continue;
    const path = folder ? `${folder}/${entry.name}` : entry.name;
    if (entry.name === 'node_modules') found.push(path);
    else if (depth < 2 && !entry.name.startsWith('.'))
      found.push(...(await packageFolders(root, path, depth + 1)));
  }
  return found;
}

const installed = [
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'node_modules/.package-lock.json',
  'node_modules/.modules.yaml',
  'node_modules/.yarn-integrity',
];

/** Changes when the lock files or what is installed from them change. */
async function packageStamp(root: string, folders: readonly string[]): Promise<string> {
  const found: string[] = [];
  for (const folder of new Set(['', ...folders.map((path) => path.slice(0, -12))]))
    for (const name of installed) {
      const data = await readFile(join(root, folder, name)).catch(() => null);
      if (data) found.push(`${folder}/${name}:${hashOf(data)}`);
    }
  return hashOf(found.join('\n'));
}

export async function createCopy(
  project: string,
  taskDir: string,
  name: string,
  /** Installed packages are cloned only where commands run on this computer. */
  install = true,
): Promise<{ copy: Copy; notes: string[] }> {
  const root = await realpath(project);
  const dir = join(await realpath(taskDir), name);
  try {
    return await fill(root, taskDir, dir, install);
  } catch (error) {
    await dropWorktree(root, dir);
    throw error;
  }
}

/** Clears what a copy that could not be made left behind. */
export async function clearCopy(taskDir: string): Promise<void> {
  for (const name of ['base', 'undo', 'ignore.git', 'manifest.json'])
    await rm(join(taskDir, name), { recursive: true, force: true, maxRetries: 10 });
}

export async function sourceFiles(root: string, repo: boolean, taskDir: string): Promise<string[]> {
  return repo
    ? listed(
        await git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root }),
      )
    : unignored(taskDir, root);
}

/** Brings one file of the project into the copy and keeps what it started from. */
async function bring(
  root: string,
  taskDir: string,
  dir: string,
  path: string,
): Promise<Entry | 'outside' | null> {
  const from = join(root, path);
  const found = await lstat(from).catch(() => null);
  if (!found) return null;
  // A folder above that is a link could lead anywhere.
  if ((await realpath(dirname(from))) !== resolve(root, dirname(path))) return 'outside';
  const to = join(dir, path);
  if (found.isSymbolicLink()) {
    const target = await readlink(from);
    if (isAbsolute(target) || !within(root, resolve(dirname(from), target))) return 'outside';
    await mkdir(dirname(to), { recursive: true });
    await rm(to, { force: true });
    await symlink(target, to);
  } else if (found.isFile()) {
    await place(from, to);
    await place(to, join(taskDir, 'base', path));
    await chmod(to, found.mode & 0o777);
  } else return null;
  return { ...((await entryAt(to)) as Entry), src: found.mtimeMs };
}

async function dropWorktree(project: string, dir: string): Promise<void> {
  await git(['worktree', 'remove', '--force', dir], { cwd: project }).catch(() => {});
}

async function fill(
  root: string,
  taskDir: string,
  dir: string,
  install: boolean,
): Promise<{ copy: Copy; notes: string[] }> {
  await mkdir(join(taskDir, 'base'), { recursive: true, mode: 0o700 });
  const repo = await isRepository(root);
  const files = await sourceFiles(root, repo, taskDir);
  if (files.length > maxFiles) throw new Refused('This folder has too many files to work on.');
  if (repo) {
    // No checkout: hooks and filters do not run, and the files come from the folder as it is now.
    await git(['worktree', 'add', '-q', '--detach', '--no-checkout', dir, 'HEAD'], { cwd: root });
    await git(['read-tree', 'HEAD'], { cwd: dir });
  } else await mkdir(dir, { recursive: true });
  const store = repo
    ? await git(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: root })
    : '';
  const manifest: Manifest = {
    project: root,
    repo,
    git: store.trim(),
    dir,
    base: {},
    accepted: {},
  };
  const secrets: string[] = [];
  const links: string[] = [];
  let bytes = 0;
  for (const path of new Set(files)) {
    if (path.endsWith('/')) continue;
    if (isSecretPath(path)) {
      secrets.push(path);
      continue;
    }
    if (skipped(path)) continue;
    const found = await lstat(join(root, path)).catch(() => null);
    if (found?.isFile()) {
      bytes += found.size;
      if (bytes > maxBytes) throw new Refused('This folder is too large to work on.');
    }
    const entry = await bring(root, taskDir, dir, path);
    if (entry === 'outside') links.push(path);
    else if (entry) manifest.base[path] = entry;
  }
  const notes: string[] = [];
  const hidden = [
    ...secrets,
    ...(await readdir(root)).filter((file) => isSecretPath(file) && !secrets.includes(file)),
  ];
  if (hidden.length)
    notes.push(
      `Not in the copy, because they may hold secrets: ${hidden.slice(0, 8).join(', ')}. What needs them will not work there.`,
    );
  if (links.length)
    notes.push(
      `Links that lead out of the project are not in the copy: ${links.slice(0, 5).join(', ')}.`,
    );
  const packages = install ? await packageFolders(root) : [];
  for (const folder of packages)
    await cloneFolder(join(root, folder), join(dir, folder)).catch(() =>
      notes.push(`Installed packages in ${folder} could not be copied.`),
    );
  if (install && !packages.length && existsSync(join(root, 'package.json')))
    notes.push('Packages are not installed in this project, so the copy has none either.');
  if (install) manifest.packages = await packageStamp(root, packages);
  const copy = new Copy(taskDir, manifest);
  await copy.save();
  return { copy, notes };
}

export async function openCopy(taskDir: string): Promise<Copy> {
  const manifest = JSON.parse(await readFile(join(taskDir, 'manifest.json'), 'utf8')) as Manifest;
  return new Copy(taskDir, manifest);
}

export class Copy {
  readonly #task: string;
  readonly #manifest: Manifest;
  constructor(taskDir: string, manifest: Manifest) {
    this.#task = taskDir;
    this.#manifest = manifest;
  }

  get dir(): string {
    return this.#manifest.dir;
  }

  get git(): string {
    return this.#manifest.git;
  }

  /** Clones the installed packages again when the person installed something else since. */
  async #repackage(): Promise<boolean> {
    const { project, dir, packages } = this.#manifest;
    const folders = await packageFolders(project);
    const stamp = await packageStamp(project, folders);
    if (stamp === packages) return false;
    this.#manifest.packages = stamp;
    // A copy from before the stamp was kept is only stamped.
    if (packages === undefined) return false;
    for (const folder of new Set([...folders, ...(await packageFolders(dir))])) {
      const full = join(dir, folder);
      await realWithin(dir, dirname(full));
      await rm(full, { recursive: true, force: true });
    }
    for (const folder of folders)
      await cloneFolder(join(project, folder), join(dir, folder)).catch(() => {});
    return true;
  }

  /** Takes in what the person changed since. Only for a copy with nothing waiting in it. */
  async refresh(repackage = true): Promise<{ files: number; packages: boolean }> {
    const { project, repo, dir, base, accepted } = this.#manifest;
    const present = new Set<string>();
    let changed = 0;
    for (const path of new Set(await sourceFiles(project, repo, this.#task))) {
      if (path.endsWith('/') || skipped(path)) continue;
      const found = await lstat(join(project, path)).catch(() => null);
      if (!found || (!found.isFile() && !found.isSymbolicLink())) continue;
      present.add(path);
      const old = base[path];
      if (old && old.src === found.mtimeMs && old.size === found.size) continue;
      const entry = await bring(project, this.#task, dir, path).catch(() => null);
      if (!entry || entry === 'outside') continue;
      if (!old || !same(entry, old)) {
        changed++;
        delete accepted[path];
      }
      base[path] = entry;
    }
    for (const path of Object.keys(base)) {
      if (present.has(path)) continue;
      await rm(join(dir, path), { force: true });
      await rm(join(this.#task, 'base', path), { force: true });
      delete base[path];
      delete accepted[path];
      changed++;
    }
    if (repo) {
      const head = (await git(['rev-parse', 'HEAD'], { cwd: project })).trim();
      await git(['update-ref', '--no-deref', 'HEAD', head], { cwd: dir });
      await git(['read-tree', 'HEAD'], { cwd: dir });
    }
    const packages = repackage && (await this.#repackage());
    await this.save();
    return { files: changed, packages };
  }

  async save(): Promise<void> {
    const path = join(this.#task, 'manifest.json');
    await writeFile(path + '.new', JSON.stringify(this.#manifest), { mode: 0o600 });
    await rename(path + '.new', path);
  }

  async #inCopy(path: string): Promise<Entry | null> {
    const full = join(this.dir, path);
    const base = this.#manifest.base[path];
    const found = await lstat(full).catch(() => null);
    if (!found) return null;
    if (
      base &&
      !base.link &&
      found.isFile() &&
      found.size === base.size &&
      found.mtimeMs === base.mtime
    )
      return base.exec === ((found.mode & 0o100) !== 0) ? base : { ...base, exec: !base.exec };
    // A link put in place of a folder would read something else.
    const parent = await realpath(dirname(full)).catch(() => '');
    if (parent !== resolve(this.dir, dirname(path))) return null;
    const entry = await entryAt(full);
    return entry === 'folder' ? null : entry;
  }

  /** The person's file as it is now. `folder` stands for anything that is not a plain file. */
  async #theirs(path: string): Promise<{ full: string; entry: Entry | 'folder' | null }> {
    const full = join(this.#manifest.project, path);
    const parent = await realWithin(this.#manifest.project, dirname(full)).catch(() => '');
    if (parent !== dirname(full)) return { full, entry: 'folder' };
    const entry = await entryAt(full);
    return { full, entry: entry !== 'folder' && entry?.link ? 'folder' : entry };
  }

  async #paths(): Promise<string[]> {
    const now = await unignored(this.#task, this.dir);
    return [...new Set([...Object.keys(this.#manifest.base), ...now])]
      .filter((path) => !path.endsWith('/') && !skipped(path))
      .sort();
  }

  /** Which of these the ignore rules of the copy keep out, whether or not they exist yet. */
  async ignored(paths: readonly string[]): Promise<Set<string>> {
    if (!paths.length) return new Set();
    const store = join(this.#task, 'ignore.git');
    if (!existsSync(store)) await unignored(this.#task, this.dir);
    const out = await git(
      ['--git-dir', store, '--work-tree', this.dir, 'check-ignore', '--no-index', '-z', '--stdin'],
      // With "./" a name that starts with ":" is a name and not a magic pathspec.
      { cwd: this.dir, own: true, input: paths.map((path) => `./${path}\0`).join('') },
    ).catch((error: { code?: unknown }) => {
      // It exits with 1 when none of them is ignored.
      if (error.code === 1) return '';
      throw error;
    });
    return new Set(listed(out).map((path) => path.slice(2)));
  }

  /** What the project holds now, as the agent may see it. */
  async files(): Promise<string[]> {
    const found = [];
    for (const path of await this.#paths())
      if (await lstat(join(this.dir, path)).catch(() => null)) found.push(path);
    return found;
  }

  async #text(folder: string, path: string): Promise<{ text: string; binary: boolean }> {
    const full = join(folder, path);
    const found = await lstat(full).catch(() => null);
    if (!found) return { text: '', binary: false };
    if (found.isSymbolicLink()) return { text: 'Link to ' + (await readlink(full)), binary: false };
    if (found.size > maxText) return { text: '', binary: true };
    const data = await readFile(full);
    return data.subarray(0, 8000).includes(0)
      ? { text: '', binary: true }
      : { text: data.toString('utf8'), binary: false };
  }

  async #lines(path: string) {
    const [before, after] = await Promise.all([
      this.#text(join(this.#task, 'base'), path),
      this.#text(this.dir, path),
    ]);
    const binary = before.binary || after.binary;
    return { binary, lines: binary ? [] : diffLines(before.text, after.text) };
  }

  async changes(): Promise<CodeChange[]> {
    const changes: CodeChange[] = [];
    const { base, accepted } = this.#manifest;
    for (const path of await this.#paths()) {
      const from = base[path] ?? null;
      const to = await this.#inCopy(path);
      if (same(to, from)) continue;
      const theirs = (await this.#theirs(path)).entry;
      const { binary, lines } = await this.#lines(path);
      changes.push({
        path,
        kind: !from ? 'added' : !to ? 'deleted' : 'modified',
        ...diffCount(lines),
        binary,
        state: same(theirs, from) || same(theirs, to) ? 'pending' : 'conflict',
        canUndo: !!accepted[path] && same(theirs, accepted[path].after),
      });
      if (changes.length >= 500) break;
    }
    for (const [path, { before, after }] of Object.entries(accepted)) {
      if (changes.some((change) => change.path === path)) continue;
      const { binary } = await this.#lines(path);
      changes.push({
        path,
        kind: !before ? 'added' : !after ? 'deleted' : 'modified',
        added: 0,
        removed: 0,
        binary,
        state: 'accepted',
        canUndo: same((await this.#theirs(path)).entry, after),
      });
    }
    return changes;
  }

  #known(path: string): string {
    if (typeof path !== 'string' || skipped(path) || isAbsolute(path) || path.includes('\\'))
      throw new Refused('This file is not part of the changes.');
    return path;
  }

  async diff(value: string): Promise<CodeDiff> {
    const path = this.#known(value);
    const { accepted } = this.#manifest;
    let { binary, lines } = await this.#lines(path);
    // An accepted file is compared with what it was before the yes.
    if (accepted[path] && lines.every((line) => line.kind === 'same')) {
      const [before, after] = await Promise.all([
        this.#text(join(this.#task, 'undo'), path),
        this.#text(this.dir, path),
      ]);
      binary = before.binary || after.binary;
      lines = binary ? [] : diffLines(before.text, after.text);
    }
    const near = new Set<number>();
    lines.forEach((line, at) => {
      if (line.kind !== 'same') for (let i = at - context; i <= at + context; i++) near.add(i);
    });
    const shown: CodeDiffLine[] = [];
    let at = 0;
    for (; at < lines.length && shown.length < maxShown; at++) {
      if (near.has(at)) shown.push({ kind: lines[at].kind, text: lines[at].text.slice(0, 400) });
      else if (shown.at(-1)?.kind !== 'gap') shown.push({ kind: 'gap', text: '' });
    }
    return { path, binary, truncated: at < lines.length, lines: shown };
  }

  /** The whole file as the copy has it now, to read and not to edit. */
  async read(value: string): Promise<{ text: string; binary: boolean }> {
    const path = this.#known(value);
    await realWithin(this.dir, join(this.dir, path));
    const { text, binary } = await this.#text(this.dir, path);
    return { text: text.slice(0, 200_000), binary };
  }

  /** Checked after copying, because a running program could have swapped the file meanwhile. */
  async #write(full: string, from: string, entry: Entry): Promise<void> {
    const staged = join(dirname(full), `.maxelle-${randomUUID()}`);
    const mode = await lstat(full).then(
      (found) => found.mode & 0o777,
      () => 0o644,
    );
    try {
      await copyFile(from, staged);
      if (hashOf(await readFile(staged)) !== entry.hash)
        throw new Refused('A file changed while it was being accepted. Look at it again.');
      await chmod(staged, entry.exec ? mode | 0o100 : mode & ~0o111);
      await rename(staged, full);
    } finally {
      await rm(staged, { force: true });
    }
  }

  /** Writes one change into the person's folder, only where their file is what the copy began with. */
  async accept(value: string): Promise<'accepted' | 'conflict'> {
    const path = this.#known(value);
    const { base, accepted } = this.#manifest;
    const from = base[path] ?? null;
    const to = await this.#inCopy(path);
    if (same(to, from)) return 'accepted';
    if (from?.link || to?.link) throw new Refused(`${path} is a link. Links are not applied.`);
    const { full, entry: theirs } = await this.#theirs(path);
    if (!same(theirs, from) && !same(theirs, to)) return 'conflict';
    const kept = join(this.#task, 'undo', path);
    if (!accepted[path] && from) await place(join(this.#task, 'base', path), kept);
    if (!same(theirs, to)) {
      if (!to) await rm(full);
      else {
        await mkdir(dirname(full), { recursive: true });
        await this.#write(full, join(this.dir, path), to);
      }
    }
    accepted[path] = { before: accepted[path] ? accepted[path].before : from, after: to };
    if (to) {
      await place(join(this.dir, path), join(this.#task, 'base', path));
      base[path] = to;
    } else {
      await rm(join(this.#task, 'base', path), { force: true });
      delete base[path];
    }
    await this.save();
    return 'accepted';
  }

  /** Takes an accepted change back, while the file is still as the accept left it. */
  async undo(value: string): Promise<void> {
    const path = this.#known(value);
    const { base, accepted } = this.#manifest;
    const record = accepted[path];
    if (!record) throw new Refused('There is nothing to undo here.');
    const { full, entry: theirs } = await this.#theirs(path);
    if (!same(theirs, record.after))
      throw new Refused(`${path} was changed since, so it stays as it is.`);
    const { before } = record;
    const kept = join(this.#task, 'undo', path);
    if (before) {
      await mkdir(dirname(full), { recursive: true });
      await this.#write(full, kept, before);
      await place(kept, join(this.#task, 'base', path));
      base[path] = { ...before, mtime: 0 };
    } else {
      await rm(full, { force: true });
      await rm(join(this.#task, 'base', path), { force: true });
      delete base[path];
    }
    delete accepted[path];
    await this.save();
  }

  /** Drops a change from the copy. The person's folder is not touched. */
  async discard(value: string): Promise<void> {
    const path = this.#known(value);
    const full = join(this.dir, path);
    const parent = await realWithin(this.dir, dirname(full));
    const target = join(parent, basename(full));
    const from = this.#manifest.base[path];
    await rm(target, { force: true, recursive: true });
    if (!from) return;
    if (from.link) {
      await symlink(await readlink(join(this.#manifest.project, path)), target);
    } else {
      await place(join(this.#task, 'base', path), target);
      await chmod(target, from.exec ? 0o755 : 0o644);
    }
    const now = await lstat(target);
    Object.assign(from, { mtime: now.mtimeMs, size: now.size });
    await this.save();
  }

  /** The copy goes with the task. The person's folder keeps what they accepted. */
  async remove(): Promise<void> {
    if (this.#manifest.repo) await dropWorktree(this.#manifest.project, this.dir);
  }
}

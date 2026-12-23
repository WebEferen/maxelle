import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';

export async function folder(t: TestContext, files: Record<string, string> = {}): Promise<string> {
  // The usual one on Windows is in AppData, where no project may be.
  const base = (process.platform === 'win32' && process.env.RUNNER_TEMP) || tmpdir();
  const root = await realpath(await mkdtemp(join(base, 'mx-code-')));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10 }));
  await write(root, files);
  return root;
}

export async function write(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
}

export const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.test', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });

export async function repository(t: TestContext, files: Record<string, string>): Promise<string> {
  const root = await folder(t, files);
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'start');
  return root;
}

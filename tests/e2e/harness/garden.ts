/** The repository `mira/garden`: a bare one to push to, a folder with its copy, and its GitHub. */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Mira', '-c', 'user.email=mira@example.com', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: join(cwd, 'no-config') },
  }).trim();

export async function garden(about: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'maxelle-e2e-flow-')));
  const bare = join(root, 'mira', 'garden.git');
  const mine = join(root, 'garden');
  await mkdir(bare, { recursive: true });
  await mkdir(mine);
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(mine, 'init', '-q', '-b', 'main');
  await writeFile(join(mine, 'greeting.txt'), 'howdy\n');
  git(mine, 'add', '.');
  git(mine, 'commit', '-q', '-m', 'Start');
  git(mine, 'push', '-q', bare, 'main');
  git(mine, 'remote', 'add', 'origin', 'https://github.com/mira/garden.git');

  const issue = (number: number, title: string) => ({
    number,
    title,
    body: about,
    state: 'open',
    comments: 0,
    user: { login: 'kim' },
    updated_at: '2026-12-30T10:00:00Z',
    labels: [] as { name: string }[],
  });
  const issues = [issue(5, 'An old one')];
  const wrote: { path: string; body: unknown }[] = [];
  /** Every change is refused while `refuse` is on. */
  const github = { refuse: false };
  const server = createServer((req, res) => {
    let said = '';
    req.on('data', (chunk: Buffer) => (said += chunk.toString()));
    req.on('end', () => {
      const path = new URL(req.url ?? '', 'http://x').pathname;
      const one = /\/issues\/(\d+)$/.exec(path)?.[1];
      let status = 200;
      let body: unknown = [];
      if (req.method !== 'GET') {
        status = github.refuse ? 403 : 201;
        if (!github.refuse) wrote.push({ path, body: JSON.parse(said) });
        body = github.refuse ? { message: 'This issue is locked.' } : {};
      } else if (path === '/user') body = { login: 'mira', id: 7 };
      else if (path.endsWith('/actions/runs')) body = { workflow_runs: [] };
      else if (one) body = issues.find(({ number }) => number === Number(one));
      else if (path === '/repos/mira/garden/issues') body = issues;
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return Object.assign(github, {
    root,
    mine,
    issue,
    issues,
    wrote,
    branches: () => git(bare, 'branch', '--list').split('\n').length,
    routes: {
      'https://api.github.com': `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    },
    async close() {
      server.close();
      await rm(root, { recursive: true, force: true, maxRetries: 10 });
    },
  });
}
